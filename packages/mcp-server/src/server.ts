import { randomUUID } from "node:crypto";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { ARTIFACT_KINDS, acceptsTextOperations } from "@artiflow/domain/kinds";
import { applyLineOps, decodeMarkdownText, joinLines, toLines, type LineOp } from "@artiflow/domain/markdown";
import {
  BLOCK_KINDS,
  diffBlocks,
  documentBlocks,
  type DocumentBlock,
  type DocumentOperation,
} from "@artiflow/domain/document-operations";
import { PENDING_KIND, PENDING_MARKER } from "@artiflow/domain/document-blocks";
import { type Scene, type SceneV2 } from "@artiflow/domain/scene";
import { ARTIFACT_LINK_MAX_LENGTH } from "@artiflow/domain/artifact-link";
import type { SceneOperation } from "@artiflow/domain/scene-operations";
import { artifactMetadataSchema, type ArtifactMetadata } from "@artiflow/contracts/artifacts";
import { documentExportExtension, documentExportFormatSchema, documentExportMime } from "@artiflow/contracts/document";
import { exportFileStem, renderDocumentExport } from "@artiflow/domain/document-export";
import {
  McpRollback,
  type McpBackend,
  type McpCommentDocument,
  type McpCommentRow,
  type McpDocumentBlockRow,
  type McpDocumentState,
  type McpExecutor,
  type McpRevisionInput,
  type McpSuggestionBlock,
} from "@artiflow/mcp-server/ports";
import { resolveViewerLink } from "@artiflow/mcp-server/link-resolution";
import {
  loadScene,
  sceneApplyInput,
  sceneApplyOf,
  sceneCurrentOf,
  sceneOutlineInput,
  sceneOutlineOf,
  sceneReadInput,
  sceneReadOf,
  sceneSystemInput,
  sceneSystemOf,
  type SceneRefusalBody,
} from "@artiflow/mcp-server/scene-tools";

import {
  acceptsSceneAnchors,
  anchorKindsForDocument,
  anchorKindAllowed,
  anchorText,
  artboardAnchorNeedsRedactionOf,
  artboardAnchorRefusalOf,
  artboardAnchorSourceIdOf,
  artboardSourceIsReadable,
  isArtboardAnchor,
  blockAnchorIsCurrent,
  pinnedArtboardAnchorSourceOf,
  redactArtboardAnchor,
  isSceneAnchor,
  sceneAnchorIsOrphaned,
  sceneAnchorRefusal,
  type AnyCommentAnchor,
} from "@artiflow/domain/comment-anchors";
import { commentAnchorSchema } from "@artiflow/contracts/comments";
import { sceneArtboardIdentitiesOf } from "@artiflow/domain/scene-artboard";
import { MCP_SERVER_INFO, type McpClaims } from "./claims.ts";

export { ARTIFACT_VIEWER_RESOURCE_URI } from "@artiflow/mcp-server/constants";
import {
  ARTIFACT_VIEWER_RESOURCE_URI,
  BASE64,
  HEX_SHA256,
  MAX_DOCUMENT_APPLY_OPS,
  MAX_DOCUMENT_DIFF_ENTRIES,
  MAX_DOCUMENT_QUERY_RESULTS,
  MAX_DOCUMENT_READ_BLOCKS,
  MAX_DOCUMENT_READ_BYTES,
  MAX_DOCUMENT_READ_LINES,
  MAX_MCP_ASSET_BASE64_CHARS,
  MAX_MCP_ASSET_BYTES,
  MAX_OUTLINE_INTENT_CHARS,
  MAX_OUTLINE_ITEMS,
  MAX_SCENE_READ_BYTES,
  MAX_SCENE_READ_NODES,
  digestOf,
  refusal as pkgRefusal,
  refusalOf as pkgRefusalOf,
  reply as pkgReply,
  replyWith as pkgReplyWith,
  type ToolReply,
  type VersionState,
  versionStateOf as pkgVersionStateOf,
  UUID_RE,
  VIEWER_RESOURCE_MIME,
  VIEWER_TOOL_META,
  WRITE_SCOPE,
} from "@artiflow/mcp-server/constants";
import { recoveryFor, type RecoveryRequest } from "./recovery.ts";
type DraftVersionState = VersionState;
type Access = { ok: true; userId: string } | { ok: false; reply: ToolReply };
type DocumentRefusal = {
  ok: false;
  kind: string;
  reason: string;
  currentSeq?: number;
  opIndex?: number;
  blockId?: string;
  currentHash?: string;
  currentRev?: number;
  nearest?: readonly { blockId: string; line: number; hash: string; rev: number }[];
  artifactKind?: string;
};

class RollbackReply extends McpRollback<ToolReply> {}

const refusal = pkgRefusal;
const reply = pkgReply;
const replyWith = pkgReplyWith;
const versionStateOf = pkgVersionStateOf;
const refusalOf = pkgRefusalOf;

function decodeBase64(value: string): Uint8Array | undefined {
  if (!BASE64.test(value)) return undefined;
  const bytes = Buffer.from(value, "base64");
  return bytes.length > 0 ? bytes : undefined;
}

export type SceneDocumentInput = { artifactId: string; kind: string; scene: Scene | SceneV2; userId: string };

export type SceneDocumentRender = (input: SceneDocumentInput) => Promise<string>;

export type ArtifactToolOptions = {
  backend: McpBackend;
  viewerHtml: () => string;
  sceneDocument?: SceneDocumentRender;
  viewerUrl?: (artifactId: string) => string;
  requireScope?: string;
  readScope?: string;
};

export function createArtifactTools(options: ArtifactToolOptions): (claims: McpClaims) => McpServer {
  const { backend } = options;
  const caps = backend.caps;
  const scope = options.requireScope ?? WRITE_SCOPE;
  const readScope = options.readScope ?? scope;
  const {
    maxArtifactBytes: MAX_ARTIFACT_BYTES,
    maxChunkBytes: MAX_CHUNK_BYTES,
    maxCommentBody: MAX_COMMENT_BODY,
    maxCommentQuote: MAX_COMMENT_QUOTE,
  } = caps;
  const BASE64_CHUNK_MAX = Math.ceil((MAX_CHUNK_BYTES + 1) / 3) * 4;
  const MAX_CHUNK_INDEX = Math.floor(MAX_ARTIFACT_BYTES / MAX_CHUNK_BYTES) - 1;
  const {
    createUpload,
    putChunk,
    getUpload,
    listChunks,
    commitUpload,
    writeArtifact,
    getRevisionBytes,
    putRevisionBytes,
    getStagingChunk,
    putStagingChunk,
    getCurrentState,
    selectReadRevision,
    setRevisionCas,
    documentVersion,
    commentDocument,
    findComment: backendFindComment,
    currentRevision,
    insertComment,
    listComments,
    setCommentResolved,
    commentTransaction,
    uploadAsset,
  } = backend;
  const stagingStorageKey = (sha256: string) => `staging/${sha256}`;
  const viewerLink = (artifactId: string): { url?: string } => {
    const url = options.viewerUrl?.(artifactId);
    return url === undefined ? {} : { url };
  };
  const draftStateOf = (opened: {
    seq: number;
    publishedSeq?: number;
    revisionId?: string | null;
  }): DraftVersionState =>
    pkgVersionStateOf({
      content: "draft",
      draftSeq: opened.seq,
      publishedSeq: opened.publishedSeq ?? opened.seq,
      revisionId: opened.revisionId ?? null,
    });
  const versionStateFor = async (
    userId: string,
    artifactId: string,
    content: "draft" | "published",
    tabId?: string,
  ): Promise<DraftVersionState | undefined> => {
    const version = await documentVersion(userId, artifactId, tabId);
    return version.ok ? pkgVersionStateOf({ content, ...version.value }) : undefined;
  };
  return (claims) => {
    const server = new McpServer(MCP_SERVER_INFO);
    server.registerResource(
      "artifact-viewer",
      ARTIFACT_VIEWER_RESOURCE_URI,
      {
        title: "Artiflow viewer",
        description: "Inline preview of one Artiflow artifact, rendered by MCP Apps hosts after artifact_commit.",
        mimeType: VIEWER_RESOURCE_MIME,
      },
      async (uri) => ({
        contents: [
          {
            uri: uri.href,
            mimeType: VIEWER_RESOURCE_MIME,
            text: options.viewerHtml(),
            _meta: { ui: { csp: { connectDomains: [], frameDomains: ["blob:"] }, prefersBorder: false } },
          },
        ],
      }),
    );
    const allow = (needed: string): Access => {
      if (!claims.userId)
        return { ok: false, reply: refusal("invalid_token", "the access token carries no subject claim") };
      if (!claims.scopes.includes(needed))
        return {
          ok: false,
          reply: refusal(
            "insufficient_scope",
            `WWW-Authenticate: Bearer error="insufficient_scope", scope="${needed}"`,
            { scope: needed },
          ),
        };
      return { ok: true, userId: claims.userId };
    };

    server.registerTool(
      "artifact_start_upload",
      {
        title: "Start an artifact upload",
        description: `Open a bounded staging upload for the authenticated owner. Declares the final decoded size and its sha256; the whole-artifact digest is verified at commit. Re-sending the same uploadId with the same declaration is idempotent. The artifact kind is chosen at artifact_commit: pass kind "markdown" there to create a markdown document (default "html").`,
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
        description: `Stage one base64-encoded chunk (at most ${MAX_CHUNK_BYTES} decoded bytes, indices 0..${MAX_CHUNK_INDEX}). The server decodes the bytes and computes their sha256 itself; a byte-identical retry is idempotent and different bytes for an already staged index are a conflict.`,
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
        description: `Verify every staged chunk, recompute the whole-artifact sha256 and commit the upload as a new artifact or, with expectedRevisionId, as a compare-and-set revision. artifactId is optional and must be a canonical lowercase uuid when supplied. A digest mismatch stores no artifact row; staging keys may remain until a later cleanup unit. kind selects the artifact type and commits the choice: "html" (default) is a Page, a self-contained HTML page such as a report, dashboard, demo or tool the person uses directly in its viewer; "canvas" is a Design, a JSON scene of frames and nodes the person compares and refines in its own canvas space, so give it a title and a scene scene_apply can address; "markdown" is a document readable and line-edited over MCP, and its bytes must be valid UTF-8 text. The reply carries url, the link that opens the committed artifact's viewer, so a client without an inline preview can still open what it just created. artifact_commit ONLY finalizes a staged chunk stream; when the content already exists in your context as text, prefer the one-call artifact_write.`,
        inputSchema: {
          uploadId: z.string().min(1).max(100),
          artifactId: z.string().min(1).max(100).optional(),
          title: z.string().min(1).max(200).optional(),
          expectedRevisionId: z.string().min(1).max(100).optional(),
          kind: z.enum(ARTIFACT_KINDS).optional(),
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
            "currentRevisionId" in committed ? { currentRevisionId: committed.currentRevisionId } : {},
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
        description: `Create a new artifact (or, with artifactId plus expectedRevisionId, a compare-and-set revision) from content you already hold as text: pass the full UTF-8 document. kind commits the output the person asked for: "html" (default) is a Page, a self-contained HTML page such as a report, dashboard, demo or tool the person uses directly in its viewer; "canvas" is a Design, a JSON scene of frames and nodes the person compares and refines in its own canvas space, so give it a title and a scene scene_apply can address; "markdown" is a document readable with artifact_get_markdown and editable with artifact_edit_lines. Say plainly which one you are opening, and if the request does not decide it, choose the one that fits and name the other. The reply carries url, the link that opens the created artifact's viewer, so a client without an inline preview can still open what it just created. One call, no staging: the server computes the sha256 itself. Content over ${Math.floor(MAX_CHUNK_BYTES / 1024)} KiB decoded, or any binary artifact, goes through artifact_start_upload / artifact_put_chunk / artifact_commit instead (requires disk access).`,
        inputSchema: {
          text: z.string().min(1),
          kind: z.enum(ARTIFACT_KINDS).optional(),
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
            "currentRevisionId" in written ? { currentRevisionId: written.currentRevisionId } : {},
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

    server.registerTool(
      "artifact_get",
      {
        title: "Read one artifact revision",
        annotations: { readOnlyHint: true },
        description: `Return one owned artifact revision as base64: the current revision when revisionId is omitted, or exactly that pinned revision. Requires ${readScope}; bytes are re-read from storage, capped and re-hashed against the revision digest, so tampered or missing bytes are typed errors rather than content. kind reports the artifact type ("html" or "markdown") so a viewer can route the bytes without guessing. metadataOnly returns the revision row's metadata instead: no bytes, no storage read and no integrity claim about them.`,
        inputSchema: {
          artifactId: z.string().min(1).max(100),
          revisionId: z.string().min(1).max(100).optional(),
          metadataOnly: z.boolean().optional(),
        },
      },
      async (input) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        const row = await selectReadRevision(undefined, access.userId, input.artifactId, input.revisionId);
        if (!row) return refusal("not_found", "artifact_not_visible_to_owner", { artifactId: input.artifactId });
        if (row.deletedAt) return refusal("gone", "artifact_deleted", { artifactId: input.artifactId });
        if (!row.id || !row.sha256 || !row.storageKey || row.revisionNumber === null || row.sizeBytes === null)
          return refusal("not_found", "revision_not_found", { artifactId: input.artifactId });
        if (input.metadataOnly) {
          const metadata: ArtifactMetadata = artifactMetadataSchema.parse({
            artifactId: input.artifactId,
            revisionId: row.id,
            revisionNumber: row.revisionNumber,
            kind: row.kind,
            sha256: row.sha256,
            sizeBytes: row.sizeBytes,
            title: row.title,
          });
          const version = await versionStateFor(access.userId, input.artifactId, "published");
          return replyWith(metadata as unknown as Record<string, unknown>, {
            external: ["title"],
            ...(version === undefined ? {} : { version }),
          });
        }
        const read = await getRevisionBytes({ storageKey: row.storageKey as string, maxBytes: MAX_ARTIFACT_BYTES });
        if (!read.ok) return refusalOf(read);
        const version = await versionStateFor(access.userId, input.artifactId, "published");
        return replyWith(
          {
            artifactId: input.artifactId,
            revisionId: row.id,
            kind: row.kind,
            sha256: row.sha256,
            sizeBytes: read.value.sizeBytes,
            contentBase64: Buffer.from(read.value.bytes).toString("base64"),
          },
          { external: ["contentBase64"], ...(version === undefined ? {} : { version }) },
        );
      },
    );

    server.registerTool(
      "artifact_resolve_link",
      {
        title: "Resume an artifact from its link",
        annotations: { readOnlyHint: true },
        description: `Turn a link a person pasted into this conversation back into a usable reference: the artifact, the revision it pins, and the artboard and page it names, with their names. Link may be the absolute viewer URL or the /artifact/<id> path with its frame, page, view, width and revision query. A link whose artboard, page or revision no longer exists answers with missing set and opens nothing instead. Requires ${readScope}. Continue with artifact_get for the bytes, scene_outline or scene_read for the Design body, using the artifactId and revisionId returned here.`,
        inputSchema: {
          link: z.string().min(1).max(ARTIFACT_LINK_MAX_LENGTH),
        },
      },
      async (input) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        const outcome = await resolveViewerLink(
          { caps, selectReadRevision, getRevisionBytes },
          { link: input.link, ownerId: access.userId, viewerUrl: options.viewerUrl },
        );
        if (!outcome.ok) {
          const { error, message, ...extra } = outcome.refusal;
          return refusal(error, message, extra, recoveryFor("artifact_resolve_link", { error }, { artifactId: "" }));
        }
        return replyWith(outcome.value as unknown as Record<string, unknown>, {
          external: ["title", "target.frame.name", "target.page.name"],
        });
      },
    );

    server.registerTool(
      "artifact_update_metadata",
      {
        title: "Rename an artifact",
        description: `Change one owned artifact's title in a single operation: no upload, no chunks, no new revision — the current revision, its bytes and its sha256 stay exactly as they are. Requires ${scope}. Pass expectedRevisionId to refuse when a concurrent commit moved the pointer; omit it to rename regardless. The reply carries the persisted title plus the untouched revision pointer and count, so a caller can verify that no revision was created.`,
        inputSchema: {
          artifactId: z.string().min(1).max(100),
          title: z.string().min(1).max(200),
          expectedRevisionId: z.string().min(1).max(100).optional(),
        },
      },
      async (input) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        if (!UUID_RE.test(input.artifactId))
          return refusal("invalid_artifact_id", "artifactId must be a canonical lowercase uuid (8-4-4-4-12 hex)");
        if (input.title.trim().length === 0)
          return refusal("invalid_title", "title must contain at least one non-whitespace character");
        const result = await backend.renameArtifact({
          artifactId: input.artifactId,
          ownerId: access.userId,
          title: input.title,
          expectedRevisionId: input.expectedRevisionId ?? null,
        });
        if (!result.ok)
          return refusal(
            result.kind,
            result.reason,
            result.currentRevisionId ? { currentRevisionId: result.currentRevisionId } : {},
          );
        return replyWith(result.value as unknown as Record<string, unknown>, { external: ["title"] });
      },
    );

    const readMarkdownText = async (
      userId: string,
      artifactId: string,
    ): Promise<{ ok: true; revisionId: string; text: string } | { ok: false; reply: ToolReply }> => {
      const row = await selectReadRevision(undefined, userId, artifactId);
      if (!row) return { ok: false, reply: refusal("not_found", "artifact_not_visible_to_owner", { artifactId }) };
      if (row.deletedAt) return { ok: false, reply: refusal("gone", "artifact_deleted", { artifactId }) };
      if (!row.id || !row.sha256 || !row.storageKey)
        return { ok: false, reply: refusal("not_found", "revision_not_found", { artifactId }) };
      if (!acceptsTextOperations(row.kind))
        return {
          ok: false,
          reply: refusal("wrong_kind", "artifact_is_not_a_markdown_document", { artifactId, kind: row.kind }),
        };
      const read = await getRevisionBytes({ storageKey: row.storageKey as string, maxBytes: MAX_ARTIFACT_BYTES });
      if (!read.ok) return { ok: false, reply: refusalOf(read) };
      const decoded = decodeMarkdownText(read.value.bytes);
      if (!decoded.ok)
        return {
          ok: false,
          reply: refusal("not_valid_utf8_markdown", "stored markdown bytes are not valid UTF-8", { artifactId }),
        };
      return { ok: true, revisionId: row.id, text: decoded.text };
    };

    server.registerTool(
      "artifact_get_markdown",
      {
        title: "Read a markdown document as numbered lines",
        annotations: { readOnlyHint: true },
        description: `Return one owned markdown artifact as 1-indexed lines: the full document, or the window [from,to] with the edges clamped to the document. Requires ${readScope}; non-markdown artifacts and non-UTF-8 bytes are typed refusals, never decoded content.`,
        inputSchema: {
          artifactId: z.string().min(1).max(100),
          from: z.number().int().min(1).optional(),
          to: z.number().int().min(1).optional(),
        },
      },
      async (input) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        const loaded = await readMarkdownText(access.userId, input.artifactId);
        if (!loaded.ok) return loaded.reply;
        const lines = toLines(loaded.text);
        const from = Math.max(1, input.from ?? 1);
        const to = Math.min(lines.length, input.to ?? lines.length);
        if (from > to) return refusal("validation", "empty_line_window", { lineCount: lines.length, from, to });
        const version = await versionStateFor(access.userId, input.artifactId, "published");
        return replyWith(
          {
            artifactId: input.artifactId,
            revisionId: loaded.revisionId,
            lineCount: lines.length,
            from,
            to,
            lines: lines.slice(from - 1, to),
          },
          { external: ["lines[]"], ...(version === undefined ? {} : { version }) },
        );
      },
    );

    const LINE_OP_TEXT = z.array(z.string().max(MAX_ARTIFACT_BYTES)).min(1).max(1000);
    const lineOp = z.discriminatedUnion("op", [
      z.object({
        op: z.literal("replace"),
        from: z.number().int().min(1),
        to: z.number().int().min(1),
        expect: z.array(z.string()).optional(),
        text: LINE_OP_TEXT,
      }),
      z.object({ op: z.literal("insert"), after: z.number().int().min(0), text: LINE_OP_TEXT }),
      z.object({
        op: z.literal("delete"),
        from: z.number().int().min(1),
        to: z.number().int().min(1),
        expect: z.array(z.string()).optional(),
      }),
    ]);
    server.registerTool(
      "artifact_edit_lines",
      {
        title: "Edit a markdown document with line patch operations",
        description: `Apply bounded line operations (replace/insert/delete, 1-indexed, ranges inclusive) to one owned markdown artifact and commit the result as a new revision. Each op may carry expect: the exact current lines that must match, or the whole call refuses with the live window. expectedRevisionId is required; a stale pointer is a concurrent_edit refusal carrying the current revision id.`,
        inputSchema: {
          artifactId: z.string().min(1).max(100),
          expectedRevisionId: z.string().min(1).max(100),
          ops: z.array(lineOp).min(1).max(50),
        },
      },
      async (input) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        const loaded = await readMarkdownText(access.userId, input.artifactId);
        if (!loaded.ok) return loaded.reply;
        if (loaded.revisionId !== input.expectedRevisionId) {
          return refusal("concurrent_edit", "document_changed_since_read", {
            artifactId: input.artifactId,
            currentRevisionId: loaded.revisionId,
          });
        }
        const applied = applyLineOps(toLines(loaded.text), input.ops as LineOp[]);
        if (!applied.ok) {
          return applied.kind === "expectation_mismatch"
            ? refusal("expectation_mismatch", applied.reason, { opIndex: applied.opIndex, window: applied.window })
            : refusal(
                "validation",
                applied.kind === "empty_ops"
                  ? "ops_required"
                  : ((applied as { reason?: string }).reason ?? "invalid_line_operation"),
                { opIndex: (applied as { opIndex?: number }).opIndex },
              );
        }
        const bytes = new TextEncoder().encode(joinLines(applied.value));
        if (bytes.length === 0) return refusal("validation", "bytes_required");
        if (bytes.length > MAX_ARTIFACT_BYTES)
          return refusal("too_large", "edited_document_exceeds_the_artifact_cap", { maxBytes: MAX_ARTIFACT_BYTES });
        const sha256 = digestOf(bytes);
        const stored = await putRevisionBytes({ sha256, bytes });
        if (!stored.ok) return refusalOf(stored);
        const state = await getCurrentState(input.artifactId, access.userId);
        if (!state.ok) return refusal(state.kind, state.reason);
        const next: McpRevisionInput = {
          revision: state.value.revisionCount + 1,
          sizeBytes: bytes.length,
          sha256,
          storageKey: stored.value.storageKey,
          observedSizeBytes: bytes.length,
        };
        const advanced = await setRevisionCas({
          artifactId: input.artifactId,
          ownerId: access.userId,
          expectedRevisionId: input.expectedRevisionId,
          next,
        });
        if (!advanced.ok)
          return refusal(
            advanced.kind,
            advanced.reason,
            advanced.currentRevisionId ? { currentRevisionId: advanced.currentRevisionId } : {},
          );
        return reply({
          artifactId: input.artifactId,
          revisionId: advanced.value.revisionId,
          revisionNumber: advanced.value.revisionNumber,
          lineCount: applied.value.length,
          appliedOps: input.ops.length,
          sha256,
        });
      },
    );

    const provenanceSchema = z.object({ external: z.array(z.string()) });
    const documentIdSchema = z.string().min(1).max(100);
    const tabNote = ` Every document tool takes an optional tabId and addresses the main tab when it is omitted; document_tabs lists the tabs one document holds, and a tabId it does not hold refuses with unknown_tab.`;
    const tabIdSchema = z
      .string()
      .regex(/^[a-z0-9][a-z0-9_-]{0,31}$/)
      .optional()
      .describe(
        "Optional tab of the document, defaulting to the main tab. Any tab other than main accepts a tab id from document_tabs; an id the document does not hold refuses with unknown_tab.",
      );
    const documentFailure = (
      failure: DocumentRefusal,
      artifactId?: string,
      context?: { tool: string; request: RecoveryRequest },
    ): ToolReply => {
      const detail: Record<string, unknown> = artifactId === undefined ? {} : { artifactId };
      if (failure.artifactKind !== undefined) detail.kind = failure.artifactKind;
      if (failure.currentSeq !== undefined) detail.currentSeq = failure.currentSeq;
      if (failure.opIndex !== undefined) detail.opIndex = failure.opIndex;
      if (failure.blockId !== undefined) detail.blockId = failure.blockId;
      if (failure.currentHash !== undefined) detail.currentHash = failure.currentHash;
      if (failure.currentRev !== undefined) detail.currentRev = failure.currentRev;
      if (failure.nearest !== undefined) detail.nearest = failure.nearest;
      const error = failure.kind === "operation_rejected" ? "invalid_operation" : failure.kind;
      return refusal(
        error,
        failure.reason,
        detail,
        context === undefined
          ? undefined
          : recoveryFor(context.tool, { error, message: failure.reason, ...detail }, context.request),
      );
    };
    const searchTextOf = (ops: readonly unknown[], opIndex: number | undefined): string | undefined => {
      const op = ops[opIndex ?? 0];
      if (typeof op !== "object" || op === null) return undefined;
      const record = op as Record<string, unknown>;
      for (const key of ["markdown", "text", "find"])
        if (typeof record[key] === "string" && (record[key] as string).length > 0)
          return (record[key] as string).slice(0, 200);
      return undefined;
    };
    const editedFrameId = (ops: readonly unknown[]): string | undefined => {
      for (const op of ops)
        if (typeof op === "object" && op !== null) {
          const record = op as Record<string, unknown>;
          if (record.op === "edit_artboard" && typeof record.frameId === "string") return record.frameId;
        }
      return undefined;
    };
    const openDocument = async (
      userId: string,
      artifactId: string,
      tabId?: string,
    ): Promise<McpDocumentState | ToolReply> => {
      const opened = await backend.documentOpen(userId, artifactId, tabId);
      return opened.ok ? opened.value : documentFailure(opened, artifactId);
    };
    type IndexedBlock = { block: DocumentBlock; row: McpDocumentBlockRow };
    const alignedBlocks = async (
      userId: string,
      artifactId: string,
      text: string,
      tabId?: string,
    ): Promise<{ pairs: IndexedBlock[]; rows: McpDocumentBlockRow[] } | ToolReply> => {
      const indexed = await backend.documentBlocks(userId, artifactId, tabId);
      if (!indexed.ok) return documentFailure(indexed, artifactId);
      const scanned = documentBlocks(text);
      const live = indexed.value.filter((row) => !row.deleted).sort((left, right) => left.ordinal - right.ordinal);
      const aligned = scanned.length === live.length && live.every((row, position) => row.ordinal === position);
      if (!aligned)
        return refusal("block_index_out_of_sync", "the block index and the draft text disagree", {
          artifactId,
          scannedBlocks: scanned.length,
          indexedBlocks: live.length,
        });
      return {
        pairs: scanned.map((block, position) => ({ block, row: live[position] as McpDocumentBlockRow })),
        rows: indexed.value,
      };
    };
    const stableEntry = ({ block, row }: IndexedBlock): Record<string, unknown> => ({
      id: row.blockId,
      kind: row.kind,
      line: block.line,
      ...(row.intent === null ? {} : { intent: row.intent }),
    });
    const projectionEntry = ({ block, row }: IndexedBlock): Record<string, unknown> => ({
      ...stableEntry({ block, row }),
      endLine: block.endLine,
      ...(block.level === undefined ? {} : { level: block.level }),
    });
    const indexedEntry = (pair: IndexedBlock): Record<string, unknown> => ({
      ...projectionEntry(pair),
      hash: pair.row.hash,
      rev: pair.row.rev,
    });
    const nearestBlocks = (
      pairs: readonly IndexedBlock[],
      anchorLine: number,
      excluded: string,
    ): Record<string, unknown>[] =>
      [...pairs]
        .filter((pair) => pair.row.blockId !== excluded)
        .sort(
          (left, right) =>
            Math.abs(left.block.line - anchorLine) - Math.abs(right.block.line - anchorLine) ||
            left.block.line - right.block.line,
        )
        .slice(0, 3)
        .map(stableEntry);
    const documentOp = z.discriminatedUnion("op", [
      z.object({
        op: z.literal("replace_text"),
        find: z.string().min(1),
        replace: z.string(),
        all: z.boolean().optional(),
        expectedOccurrences: z.number().int().min(1).optional(),
      }),
      z.object({
        op: z.literal("insert_text"),
        text: z.string().min(1),
        at: z.object({ line: z.number().int().min(1), column: z.number().int().min(1) }).optional(),
      }),
      z.object({
        op: z.literal("delete_range"),
        start: z.object({ line: z.number().int().min(1), column: z.number().int().min(1) }),
        end: z.object({ line: z.number().int().min(1), column: z.number().int().min(1) }),
      }),
      z.object({
        op: z.literal("append_blocks"),
        text: z.string().min(1),
        blockId: z.string().min(1).optional(),
      }),
      z.object({ op: z.literal("replace_document"), text: z.string().min(1) }),
      z
        .object({
          op: z.literal("replace_block"),
          blockId: z.string().min(1),
          markdown: z.string().min(1),
          ifHash: z.string().min(1).optional(),
          ifRev: z.number().int().min(0).optional(),
        })
        .strict(),
      z
        .object({
          op: z.literal("insert_blocks"),
          markdown: z.string().min(1),
          beforeBlockId: z.string().min(1).optional(),
          afterBlockId: z.string().min(1).optional(),
        })
        .strict(),
      z
        .object({
          op: z.literal("delete_block"),
          blockId: z.string().min(1),
          ifHash: z.string().min(1).optional(),
          ifRev: z.number().int().min(0).optional(),
        })
        .strict(),
      z
        .object({
          op: z.literal("move_block"),
          blockId: z.string().min(1),
          beforeBlockId: z.string().min(1).optional(),
          afterBlockId: z.string().min(1).optional(),
          ifHash: z.string().min(1).optional(),
          ifRev: z.number().int().min(0).optional(),
        })
        .strict(),
    ]);
    const suggestionOp = z.discriminatedUnion("op", [
      z.object({
        op: z.literal("replace_block"),
        blockId: z.string().min(1),
        markdown: z.string().min(1),
        ifHash: z.string().min(1),
      }),
      z.object({
        op: z.literal("insert_blocks"),
        markdown: z.string().min(1),
        beforeBlockId: z.string().min(1).optional(),
        afterBlockId: z.string().min(1).optional(),
        ifHash: z.string().min(1),
      }),
      z.object({ op: z.literal("delete_block"), blockId: z.string().min(1), ifHash: z.string().min(1) }),
      z.object({
        op: z.literal("move_block"),
        blockId: z.string().min(1),
        beforeBlockId: z.string().min(1).optional(),
        afterBlockId: z.string().min(1).optional(),
        ifHash: z.string().min(1),
      }),
    ]);
    const suggestionStatus = z.enum(["open", "accepted", "rejected", "withdrawn"]);
    const suggestionVerdict = z.enum(["accept", "reject", "withdraw"]);
    const trimBlockMarkdown = (markdown: string): string => markdown.replace(/^\n+/, "").replace(/\n+$/, "");
    const proposalText = (text: string, proposals: readonly McpSuggestionBlock[]): string => {
      let head = "";
      let body = text;
      let tail = "";
      for (const proposal of proposals) {
        const operation = proposal.op as unknown as Record<string, unknown>;
        const mark = proposal.suggestionId;
        if (operation.op === "replace_block" && typeof operation.markdown === "string")
          body = `<ins s="${mark}">${trimBlockMarkdown(operation.markdown)}</ins><del s="${mark}">${body}</del>`;
        else if (operation.op === "delete_block") body = `<del s="${mark}">${body}</del>`;
        else if (operation.op === "insert_blocks" && typeof operation.markdown === "string") {
          const inserted = `<ins s="${mark}">${trimBlockMarkdown(operation.markdown)}</ins>`;
          if (typeof operation.afterBlockId === "string") tail += inserted;
          else head += inserted;
        }
      }
      return head + body + tail;
    };
    const openProposals = async (
      ownerId: string,
      artifactId: string,
      tabId?: string,
    ): Promise<Map<string, McpSuggestionBlock[]> | ToolReply> => {
      const listed = await backend.documentSuggestions(ownerId, artifactId, "open", tabId);
      if (!listed.ok) return documentFailure(listed, artifactId);
      const targets = new Map<string, McpSuggestionBlock[]>();
      for (const suggestion of listed.value.suggestions)
        for (const entry of suggestion.blocks) {
          const list = targets.get(entry.blockId) ?? [];
          list.push({ suggestionId: suggestion.id, blockId: entry.blockId, op: entry.op });
          targets.set(entry.blockId, list);
        }
      return targets;
    };
    server.registerTool(
      "document_create",
      {
        title: "Create a markdown document",
        description: `Create a markdown document inside the product in one call: no upload, no chunking, no file on disk. kind defaults to "markdown" and must name a kind whose agent write mode is text operations, so a kind edited as a whole document refuses with wrong_kind and belongs on artifact_write. When text is omitted the document starts as "# <title>" so the published title keeps matching the request. outline is the alternative to text for a document that is born as a skeleton: up to ${MAX_OUTLINE_ITEMS} sections of 1-${MAX_OUTLINE_INTENT_CHARS} characters, one line each, written as a "# <title>" heading plus one "${PENDING_MARKER} <intent>" block per section, separated by blank lines. Those blocks are indexed with kind pending and meta intent, so document_outline and document_read report their intent and a replace_block on that id turns the skeleton into content, answering a pending_ended notice. text and outline are exclusive. Returns the artifact identity shape artifact_write returns plus seq, the sequence document_apply accepts as baseSeq, pending: the created skeleton blocks with their stable id and intent, and notices, always empty for a creation.`,
        inputSchema: {
          title: z.string().min(1).max(200),
          kind: z.enum(ARTIFACT_KINDS).optional(),
          text: z.string().optional(),
          outline: z.array(z.object({ intent: z.string() })).optional(),
        },
        outputSchema: {
          artifactId: z.string(),
          revisionId: z.string(),
          revisionNumber: z.number().int(),
          sizeBytes: z.number().int(),
          observedSizeBytes: z.number().int(),
          sha256: z.string().regex(HEX_SHA256),
          seq: z.number().int(),
          pending: z.array(z.object({ id: z.string(), intent: z.string() })),
          notices: z.array(z.object({ code: z.string(), ids: z.array(z.string()).optional() })),
        },
      },
      async (input) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        const kind = input.kind ?? "markdown";
        if (!acceptsTextOperations(kind))
          return refusal("wrong_kind", "kind_does_not_accept_text_operations", {
            kind,
            acceptedKinds: ARTIFACT_KINDS.filter((candidate) => acceptsTextOperations(candidate)),
          });
        if (input.text !== undefined && input.outline !== undefined)
          return refusal("validation", "outline_and_text_are_exclusive", { outlineItems: input.outline.length });
        const intents: string[] = [];
        for (const [index, entry] of (input.outline ?? []).entries()) {
          const intent = entry.intent.trim();
          if (intent.length === 0 || intent.length > MAX_OUTLINE_INTENT_CHARS)
            return refusal("validation", "outline_intent_out_of_range", {
              index,
              minChars: 1,
              maxChars: MAX_OUTLINE_INTENT_CHARS,
              observedChars: intent.length,
            });
          if (/[\r\n]/.test(entry.intent)) return refusal("validation", "outline_intent_is_one_line", { index });
          intents.push(intent);
        }
        if (input.outline !== undefined && intents.length === 0)
          return refusal("validation", "outline_is_empty", { minItems: 1, maxItems: MAX_OUTLINE_ITEMS });
        if (intents.length > MAX_OUTLINE_ITEMS)
          return refusal("validation", "outline_exceeds_the_section_cap", {
            maxItems: MAX_OUTLINE_ITEMS,
            requestedItems: intents.length,
          });
        const initialText =
          input.outline === undefined
            ? input.text
            : [`# ${input.title}`, ...intents.map((intent) => `${PENDING_MARKER} ${intent}`)].join("\n\n") + "\n";
        if (initialText !== undefined) {
          const bytes = new TextEncoder().encode(initialText);
          if (bytes.length > MAX_CHUNK_BYTES)
            return refusal(
              "too_large",
              `initial text exceeds the document_create cap of ${MAX_CHUNK_BYTES} bytes: create the document and append blocks with document_apply`,
              { maxBytes: MAX_CHUNK_BYTES, observedBytes: bytes.length },
            );
        }
        const created = await backend.documentCreate({
          ownerId: access.userId,
          title: input.title,
          kind,
          text: initialText,
        });
        if (!created.ok) return documentFailure(created);
        const value: Record<string, unknown> = { ...created.value, pending: [], notices: [] };
        if (input.outline !== undefined) {
          const indexed = await backend.documentBlocks(access.userId, created.value.artifactId);
          if (!indexed.ok) return documentFailure(indexed, created.value.artifactId);
          value.pending = [...indexed.value]
            .filter((row) => !row.deleted && row.kind === PENDING_KIND)
            .sort((left, right) => left.ordinal - right.ordinal)
            .map((row) => ({ id: row.blockId, intent: row.intent ?? "" }));
        }
        return replyWith(value, { external: ["title"] });
      },
    );
    server.registerTool(
      "document_outline",
      {
        title: "Outline a markdown document",
        annotations: { readOnlyHint: true },
        description: `Return the block index of one owned markdown document's current draft: one entry per heading, paragraph, list item, code fence, table or pending skeleton with its stable id, kind, line, endLine, hash and rev, plus level for headings and intent for a pending block. Never the text, so a large document costs one line per block. Requires ${readScope}. The ids are what document_read and document_query accept, and they survive an edit to another block; document_diff answers its own computed ids for each sequence. seq is the draft sequence document_apply accepts as baseSeq. A draft that has no block index yet gets one on this call; an index that disagrees with the text refuses with block_index_out_of_sync and both counts instead of answering ids nobody can resolve.${tabNote}`,
        inputSchema: { artifactId: documentIdSchema, tabId: tabIdSchema },
      },
      async ({ artifactId, tabId }) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        const opened = await openDocument(access.userId, artifactId, tabId);
        if ("content" in opened) return opened;
        const aligned = await alignedBlocks(access.userId, artifactId, opened.text, tabId);
        if ("content" in aligned) return aligned;
        return replyWith(
          {
            artifactId,
            tabId: tabId ?? "main",
            kind: opened.kind,
            seq: opened.seq,
            versionState: draftStateOf(opened),
            lineCount: toLines(opened.text).length,
            blockCount: aligned.pairs.length,
            blocks: aligned.pairs.map(indexedEntry),
          },
          { external: ["blocks[].intent"] },
        );
      },
    );
    server.registerTool(
      "document_read",
      {
        title: "Read a window of a markdown document",
        annotations: { readOnlyHint: true },
        description: `Read a bounded window of one owned markdown document. With no arguments it answers the outline projection (one entry per block, never the text), which carries intent for a pending skeleton block. blockIds reads at most ${MAX_DOCUMENT_READ_BLOCKS} complete blocks by stable id; from/to reads at most ${MAX_DOCUMENT_READ_LINES} numbered lines, clamped to the document. Both are capped at ${MAX_DOCUMENT_READ_BYTES} bytes, and neither may be combined with the other. Requires ${readScope}; ids come from document_outline or document_query and an id the draft no longer holds answers unknown_block with the nearest live blocks. includeSuggestions folds every open suggestion into the text of the blocks it targets, as an ins mark around the proposed text and a del mark around the current one, both carrying the suggestionId in their s attribute; it applies to blockIds reads only and leaves every other projection untouched, so the plain read is byte-identical to the draft.${tabNote}`,
        inputSchema: {
          artifactId: documentIdSchema,
          tabId: tabIdSchema,
          blockIds: z.array(z.string().min(1)).min(1).max(MAX_DOCUMENT_READ_BLOCKS).optional(),
          from: z.number().int().min(1).optional(),
          to: z.number().int().min(1).optional(),
          includeSuggestions: z.boolean().optional(),
        },
      },
      async ({ artifactId, tabId, blockIds, from, to, includeSuggestions }) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        const opened = await openDocument(access.userId, artifactId, tabId);
        if ("content" in opened) return opened;
        if (blockIds !== undefined && (from !== undefined || to !== undefined))
          return refusal("validation", "read_is_either_block_ids_or_a_line_range", { artifactId });
        if (blockIds === undefined && (from !== undefined || to !== undefined)) {
          const lines = toLines(opened.text);
          const start = Math.max(1, from ?? 1);
          const end = Math.min(lines.length, to ?? lines.length);
          if (start > end)
            return refusal("validation", "empty_line_window", { lineCount: lines.length, from: start, to: end });
          if (end - start + 1 > MAX_DOCUMENT_READ_LINES)
            return refusal("too_large", "read_window_exceeds_the_line_cap", {
              maxLines: MAX_DOCUMENT_READ_LINES,
              requestedLines: end - start + 1,
            });
          const window = lines.slice(start - 1, end);
          const observedBytes = new TextEncoder().encode(window.join("\n")).length;
          if (observedBytes > MAX_DOCUMENT_READ_BYTES)
            return refusal("too_large", "read_window_exceeds_the_byte_cap", {
              maxBytes: MAX_DOCUMENT_READ_BYTES,
              observedBytes,
            });
          return replyWith(
            {
              artifactId,
              tabId: tabId ?? "main",
              kind: opened.kind,
              seq: opened.seq,
              versionState: draftStateOf(opened),
              lineCount: lines.length,
              from: start,
              to: end,
              lines: window,
            },
            { external: ["lines[]"] },
          );
        }
        const aligned = await alignedBlocks(access.userId, artifactId, opened.text, tabId);
        if ("content" in aligned) return aligned;
        if (blockIds === undefined)
          return replyWith(
            {
              artifactId,
              tabId: tabId ?? "main",
              kind: opened.kind,
              seq: opened.seq,
              versionState: draftStateOf(opened),
              lineCount: toLines(opened.text).length,
              blockCount: aligned.pairs.length,
              blocks: aligned.pairs.map(projectionEntry),
            },
            { external: ["blocks[].intent"] },
          );
        let proposals: Map<string, McpSuggestionBlock[]> = new Map();
        if (blockIds !== undefined && includeSuggestions === true) {
          const loaded = await openProposals(access.userId, artifactId, tabId);
          if (!(loaded instanceof Map)) return loaded;
          proposals = loaded;
        }
        const window: Record<string, unknown>[] = [];
        for (const id of blockIds) {
          const pair = aligned.pairs.find((candidate) => candidate.row.blockId === id);
          if (pair === undefined) {
            const gone = aligned.rows.find((row) => row.blockId === id);
            return refusal("unknown_block", "block_not_in_outline", {
              artifactId,
              blockId: id,
              deleted: gone !== undefined,
              nearest: nearestBlocks(aligned.pairs, gone?.line ?? 1, id),
            });
          }
          const text = pair.block.content;
          const targets = proposals.get(id);
          window.push({
            ...projectionEntry(pair),
            text: targets === undefined ? text : proposalText(text, targets),
          });
        }
        const observedBytes = window.reduce((sum, entry) => sum + String(entry.text).length, 0);
        if (observedBytes > MAX_DOCUMENT_READ_BYTES)
          return refusal("too_large", "read_window_exceeds_the_byte_cap", {
            artifactId,
            maxBytes: MAX_DOCUMENT_READ_BYTES,
            observedBytes,
          });
        return replyWith(
          {
            artifactId,
            kind: opened.kind,
            seq: opened.seq,
            versionState: draftStateOf(opened),
            blocks: window,
            sizeBytes: observedBytes,
          },
          { external: ["blocks[].text"] },
        );
      },
    );
    server.registerTool(
      "document_query",
      {
        title: "Find blocks in a markdown document",
        annotations: { readOnlyHint: true },
        description: `Find blocks in one owned markdown document by case-insensitive text substring, by kind, or both, answering stable ids and line numbers only. Requires ${readScope}. At most ${MAX_DOCUMENT_QUERY_RESULTS} matches are returned and truncated reports the rest; every id is accepted by document_read.${tabNote}`,
        inputSchema: {
          artifactId: documentIdSchema,
          tabId: tabIdSchema,
          text: z.string().min(1).optional(),
          kind: z.enum([...BLOCK_KINDS, PENDING_KIND]).optional(),
          limit: z.number().int().min(1).max(MAX_DOCUMENT_QUERY_RESULTS).optional(),
        },
      },
      async ({ artifactId, tabId, text, kind, limit }) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        const opened = await openDocument(access.userId, artifactId, tabId);
        if ("content" in opened) return opened;
        if (text === undefined && kind === undefined)
          return refusal("validation", "query_needs_text_or_kind", { artifactId });
        const aligned = await alignedBlocks(access.userId, artifactId, opened.text, tabId);
        if ("content" in aligned) return aligned;
        const needle = text?.toLowerCase();
        const matches = aligned.pairs
          .filter(({ row }) => kind === undefined || row.kind === kind)
          .filter(({ block }) => needle === undefined || block.content.toLowerCase().includes(needle))
          .map(stableEntry);
        const bounded = matches.slice(0, limit ?? MAX_DOCUMENT_QUERY_RESULTS);
        return replyWith({
          artifactId,
          tabId: tabId ?? "main",
          seq: opened.seq,
          versionState: draftStateOf(opened),
          matchCount: matches.length,
          truncated: matches.length > bounded.length,
          matches: bounded,
        }, { external: ["matches[].intent"] });
      },
    );
    server.registerTool(
      "document_diff",
      {
        title: "Diff two sequences of a markdown document",
        annotations: { readOnlyHint: true },
        description: `Compare one owned markdown document at two sequences and report, per block, whether it was added, removed, changed or moved — ids, lines and the previous id of a changed block only, never the text. Requires ${readScope}. fromSeq is the sequence you last read; toSeq defaults to the current draft sequence, so an edit made by another author shows up without reading the document. A sequence that is ahead of the draft refuses with the current sequence.${tabNote}`,
        inputSchema: {
          artifactId: documentIdSchema,
          tabId: tabIdSchema,
          fromSeq: z.number().int().min(0),
          toSeq: z.number().int().min(0).optional(),
        },
      },
      async ({ artifactId, tabId, fromSeq, toSeq }) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        const opened = await openDocument(access.userId, artifactId, tabId);
        if ("content" in opened) return opened;
        const target = toSeq ?? opened.seq;
        if (fromSeq > target)
          return refusal("validation", "diff_range_is_reversed", { artifactId, fromSeq, toSeq: target });
        const blocksAt = async (seq: number): Promise<{ blocks: DocumentBlock[] } | ToolReply> => {
          if (seq === opened.seq) return { blocks: documentBlocks(opened.text) };
          const resolved = await backend.documentTextAt(access.userId, artifactId, seq, tabId);
          return resolved.ok ? { blocks: documentBlocks(resolved.value.text) } : documentFailure(resolved, artifactId);
        };
        const before = await blocksAt(fromSeq);
        if ("content" in before) return before;
        const after = await blocksAt(target);
        if ("content" in after) return after;
        const changes = diffBlocks(before.blocks, after.blocks);
        const bounded = changes.slice(0, MAX_DOCUMENT_DIFF_ENTRIES);
        return replyWith({
          artifactId,
          tabId: tabId ?? "main",
          fromSeq,
          toSeq: target,
          versionState: versionStateOf({
            content: "draft",
            draftSeq: opened.seq,
            publishedSeq: opened.publishedSeq ?? opened.seq,
            revisionId: opened.revisionId ?? null,
          }),
          changeCount: changes.length,
          truncated: changes.length > bounded.length,
          changes: bounded,
        });
      },
    );
    server.registerTool(
      "document_apply",
      {
        title: "Apply operations to a markdown document",
        description: `Apply a batch of typed operations to one owned markdown document in one atomic call, instead of resending the document. Requires ${scope}. baseSeq is the sequence you read; a stale one refuses with concurrent_edit and the current sequence, and nothing is written, except for a fully guarded batch: when every operation is a block operation carrying ifHash, the guards alone decide and the batch applies on the current text even though baseSeq advanced, so two agents editing different blocks of one document never collide. idempotencyKey names the operation: the same key with the same batch replays the stored outcome without applying it twice, and reusing it with a different batch refuses with request_payload_mismatch and writes nothing. Operations: replace_text (find/replace, optional all and expectedOccurrences), insert_text (at an optional 1-indexed line/column), delete_range (start/end, end exclusive), append_blocks (with an optional blockId to insert after that block) and replace_document. Four more address one block by the stable id document_read, document_outline and document_query report and never by line: replace_block (blockId, markdown, optional ifHash and ifRev) keeps the block id and replaces its whole text, insert_blocks (exactly one of beforeBlockId or afterBlockId, markdown) inserts new blocks beside it, delete_block (blockId, optional ifHash and ifRev) removes it, and move_block (blockId plus exactly one of beforeBlockId or afterBlockId, optional ifHash and ifRev) moves it and keeps its id. ifHash and ifRev guard one block: a guard that no longer matches the live block refuses the whole batch with stale_block, the opIndex, blockId, currentHash and currentRev and writes nothing. A blockId that is not one live block refuses with unknown_block, the opIndex and up to three nearest live blocks with their line, hash and rev. Block ids name blocks that exist before the batch, resolved against it in order: an id minted by an earlier operation of the same batch is not addressable, and replace_document discards the block ids of the text it replaces. Inserted blocks are written as given; markdown of the inserted text is trimmed of surrounding blank lines and ends with a newline. A batch is all-or-nothing: a failing operation refuses with invalid_operation, its opIndex, the named reason and the unchanged document. The reply carries the new sequence and how many operations this call applied, plus blocks: one entry per block whose hash this batch changed or minted, with its id, line, endLine, hash and rev, and deletedBlocks: the ids this batch retired. A batch that changes no block answers two empty arrays. notices carries pending_ended with the ids of the skeleton blocks this batch replaced or deleted, and stays empty when the batch touched no pending block. The accepted batch also snapshots the document when 100 operations or ten minutes are due. The reply separates the two steps: seq is the sequence this batch was stored at, publishedSeq is the last published one, and publish is "published" when this call froze a snapshot, "pending" while one is not due yet, and "failed" when the draft was stored but the snapshot could not be written, with publishFailure naming the cause; revisionId names the revision the viewer shows.${tabNote}`,
        inputSchema: {
          artifactId: documentIdSchema,
          tabId: tabIdSchema,
          baseSeq: z.number().int().min(0),
          idempotencyKey: z.string().min(1).max(100),
          ops: z.array(documentOp).min(1).max(MAX_DOCUMENT_APPLY_OPS),
        },
        outputSchema: {
          artifactId: z.string(),
          tabId: z.string(),
          baseSeq: z.number().int(),
          seq: z.number().int(),
          applied: z.number().int(),
          replayed: z.boolean(),
          published: z.boolean(),
          revisionId: z.string().nullable(),
          publishedSeq: z.number().int(),
          publish: z.enum(["published", "pending", "failed"]),
          publishFailure: z.string().nullable(),
          blocks: z.array(
            z.object({
              id: z.string(),
              line: z.number().int(),
              endLine: z.number().int(),
              hash: z.string(),
              rev: z.number().int(),
            }),
          ),
          deletedBlocks: z.array(z.string()),
          notices: z.array(z.object({ code: z.string(), ids: z.array(z.string()).optional() })),
        },
      },
      async (input) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        const applied = await backend.documentApply({
          artifactId: input.artifactId,
          ownerId: access.userId,
          authorKind: "agent",
          authorId: access.userId,
          baseSeq: input.baseSeq,
          idempotencyKey: input.idempotencyKey,
          ops: input.ops as DocumentOperation[],
          tabId: input.tabId,
        });
        if (!applied.ok)
          return documentFailure(applied, input.artifactId, {
            tool: "document_apply",
            request: {
              artifactId: input.artifactId,
              ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
              ...(applied.blockId === undefined ? {} : { blockId: applied.blockId }),
              ...(searchTextOf(input.ops, applied.opIndex) === undefined
                ? {}
                : { searchText: searchTextOf(input.ops, applied.opIndex) }),
            },
          });
        const value = {
          artifactId: input.artifactId,
          tabId: input.tabId ?? "main",
          baseSeq: input.baseSeq,
          seq: applied.value.seq,
          applied: applied.value.applied,
          replayed: applied.value.replayed,
          published: applied.value.published,
          revisionId: applied.value.revisionId,
          publishedSeq: applied.value.publishedSeq,
          publish: applied.value.publish,
          publishFailure: applied.value.publishFailure,
          blocks: applied.value.blocks,
          deletedBlocks: applied.value.deletedBlocks,
          notices: applied.value.notices,
        };
        return reply(value);
      },
    );
    server.registerTool(
      "document_suggest",
      {
        title: "Propose operations on a markdown document",
        description: `Store a proposal against one owned markdown document without touching its text or its sequence. Requires ${scope}. ops is ordered and takes the four block operations document_apply accepts, each with its ifHash: replace_block (blockId, markdown), insert_blocks (beforeBlockId or afterBlockId, markdown) where ifHash guards the anchor block, delete_block (blockId) and move_block (blockId plus beforeBlockId or afterBlockId). Every op must carry a non-empty ifHash; an op that is not a block operation refuses with invalid_operation and suggestion_op_is_not_a_block_operation, a missing guard refuses with suggestion_op_needs_if_hash, and a guard that no longer matches the live block refuses with stale_block and writes nothing. The reply carries suggestionId, status open, asOf, the digest of the guarded blocks this proposal was drafted against, and members, the block ids it was drafted on. document_read with includeSuggestions projects the proposal as an ins and a del mark carrying that suggestionId, and the draft keeps its own text until document_decide accepts it.${tabNote}`,
        inputSchema: {
          artifactId: documentIdSchema,
          tabId: tabIdSchema,
          baseSeq: z.number().int().min(0).optional(),
          ops: z.array(suggestionOp).min(1).max(MAX_DOCUMENT_APPLY_OPS),
        },
        outputSchema: {
          suggestionId: z.string(),
          tabId: z.string(),
          status: suggestionStatus,
          members: z.array(z.string()),
          asOf: z.string(),
        },
      },
      async ({ artifactId, tabId, baseSeq, ops }) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        const suggested = await backend.documentSuggest({
          artifactId,
          ownerId: access.userId,
          authorKind: "agent",
          authorId: access.userId,
          baseSeq,
          ops: ops as DocumentOperation[],
          tabId,
        });
        if (!suggested.ok) return documentFailure(suggested, artifactId);
        const value = {
          suggestionId: suggested.value.suggestionId,
          tabId: tabId ?? "main",
          status: suggested.value.status,
          members: suggested.value.members,
          asOf: suggested.value.asOf,
        };
        return reply(value);
      },
    );
    server.registerTool(
      "document_suggestions",
      {
        title: "List suggestions on a markdown document",
        annotations: { readOnlyHint: true },
        description: `List the proposals stored against one owned markdown document, oldest first, without touching its text. Requires ${readScope}. status filters to open, accepted, rejected or withdrawn and is omitted for every suggestion. Each entry carries its id, status, author, createdAt and the asOf digest document_suggest reported, plus blocks: the guarded block operations it proposes, in the order it proposed them, so a client can render them exactly as document_read does with includeSuggestions.${tabNote}`,
        inputSchema: { artifactId: documentIdSchema, tabId: tabIdSchema, status: suggestionStatus.optional() },
        outputSchema: {
          artifactId: z.string(),
          tabId: z.string(),
          suggestions: z.array(
            z.object({
              id: z.string(),
              status: suggestionStatus,
              author: z.object({ kind: z.string(), id: z.string() }),
              createdAt: z.string(),
              asOf: z.string(),
              blocks: z.array(z.object({ blockId: z.string(), op: z.record(z.string(), z.unknown()) })),
            }),
          ),
          provenance: provenanceSchema.optional(),
        },
      },
      async ({ artifactId, tabId, status }) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        const listed = await backend.documentSuggestions(access.userId, artifactId, status, tabId);
        if (!listed.ok) return documentFailure(listed, artifactId);
        const value = {
          artifactId: listed.value.artifactId,
          tabId: tabId ?? "main",
          suggestions: listed.value.suggestions.map((entry) => ({
            id: entry.id,
            status: entry.status,
            author: entry.author,
            createdAt: entry.createdAt.toISOString(),
            asOf: entry.asOf,
            blocks: entry.blocks.map((block) => ({ blockId: block.blockId, op: block.op })),
          })),
        };
        return replyWith(value, { external: ["suggestions[].blocks[].op.markdown"] });
      },
    );
    server.registerTool(
      "document_decide",
      {
        title: "Decide a suggestion on a markdown document",
        description: `Accept, reject or withdraw one stored suggestion. Requires ${scope}. Reject and withdraw only change its status and never touch the draft. Accept applies the proposed operations through the same guarded batch document_apply uses: because every op carries its ifHash, a block that changed since the proposal refuses with stale_block, its blockId, currentHash and currentRev, and leaves both the draft and the suggestion untouched and open. A suggestion that is no longer open refuses with suggestion_is_not_open; asOf, when sent, must equal the digest document_suggest reported or the call refuses with stale_suggestion. An accepted suggestion answers status accepted and applied with the sequence, the changed blocks, the deleted block ids and the notices, so a block that ended a pending skeleton still reports pending_ended.${tabNote}`,
        inputSchema: {
          suggestionId: z.string().min(1).max(100),
          tabId: tabIdSchema,
          verdict: suggestionVerdict,
          asOf: z.string().min(1).max(100).optional(),
        },
        outputSchema: {
          suggestionId: z.string(),
          tabId: z.string(),
          status: suggestionStatus,
          applied: z
            .object({
              seq: z.number().int(),
              blocks: z.array(
                z.object({
                  id: z.string(),
                  line: z.number().int(),
                  endLine: z.number().int(),
                  hash: z.string(),
                  rev: z.number().int(),
                }),
              ),
              deletedBlocks: z.array(z.string()),
              notices: z.array(z.object({ code: z.string(), ids: z.array(z.string()).optional() })),
            })
            .nullable(),
        },
      },
      async ({ suggestionId, tabId, verdict, asOf }) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        const decided = await backend.documentDecide({
          ownerId: access.userId,
          authorKind: "agent",
          authorId: access.userId,
          suggestionId,
          verdict,
          asOf,
          tabId,
        });
        if (!decided.ok) return documentFailure(decided);
        const value = {
          suggestionId: decided.value.suggestionId,
          tabId: tabId ?? "main",
          status: decided.value.status,
          applied: decided.value.applied,
        };
        return reply(value);
      },
    );
    server.registerTool(
      "document_publish",
      {
        title: "Publish a markdown document",
        description: `Snapshot one owned markdown document's current draft and move the published pointer to it in one transaction, so the viewer and the public link serve the edits made with document_apply right away. Requires ${scope}. Publishing always freezes, whatever the operation count and however little time passed since the last snapshot. A draft with no pending operations refuses with nothing_to_publish and the reason no_pending_operations, because publishing nothing is not a publish. The reply carries the published revision id and the sequence it covers, seqFrom through seqTo. Each tab publishes on its own, so document_publish freezes the tab it names and leaves the others where they were.${tabNote}`,
        inputSchema: { artifactId: documentIdSchema, tabId: tabIdSchema },
        outputSchema: {
          artifactId: z.string(),
          tabId: z.string(),
          revisionId: z.string(),
          revisionNumber: z.number().int(),
          seqFrom: z.number().int(),
          seqTo: z.number().int(),
        },
      },
      async ({ artifactId, tabId }) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        const published = await backend.documentPublish(access.userId, artifactId, tabId);
        if (!published.ok) return documentFailure(published, artifactId);
        return reply({ ...published.value, tabId: tabId ?? "main" });
      },
    );
    server.registerTool(
      "document_export",
      {
        title: "Export a markdown document as a file",
        annotations: { readOnlyHint: true },
        description: `Hand back one owned markdown document's current draft as a file in the format you name: markdown, text, html, docx or pdf. Requires ${readScope}. The reply carries the file name, the format's mime type, the byte count, the sha256 of the exact bytes and those bytes base64 encoded, so a host writes the file without a second read. Every format omits the pending skeleton blocks that document_read reports, because an unresolved skeleton is a placeholder and not document content: markdown answers the draft text as stored with those blocks removed, text renders that markdown as plain text, html is one self-contained document with its styles embedded and no external asset, and docx and pdf draw headings, paragraphs, bullet and ordered lists, code blocks, blockquotes and tables. notes is reserved and always empty. A render above the artifact cap refuses with too_large and both the cap and the observed size.${tabNote}`,
        inputSchema: { artifactId: documentIdSchema, tabId: tabIdSchema, format: documentExportFormatSchema },
      },
      async ({ artifactId, tabId, format }) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        const source = await backend.documentSource(access.userId, artifactId, tabId);
        if (!source.ok) return documentFailure(source, artifactId);
        const title = source.value.title ?? "document";
        const bytes = await renderDocumentExport({ text: source.value.text, format, title });
        if (bytes.length > MAX_ARTIFACT_BYTES)
          return refusal("too_large", "exported_document_exceeds_the_artifact_cap", {
            artifactId,
            maxBytes: MAX_ARTIFACT_BYTES,
            observedBytes: bytes.length,
          });
        return replyWith(
          {
            artifactId,
            tabId: tabId ?? "main",
            name: `${exportFileStem(title)}.${documentExportExtension[format]}`,
            mime: documentExportMime[format],
            format,
            bytes: bytes.length,
            sha256: digestOf(bytes),
            bytesBase64: Buffer.from(bytes).toString("base64"),
            notes: [],
          },
          { external: ["name", "bytesBase64"] },
        );
      },
    );

    const tabSchema = z.object({
      tabId: z.string(),
      name: z.string(),
      position: z.number().int(),
      publishedSeq: z.number().int(),
      currentRevisionId: z.string().nullable(),
    });
    const tabIdRequired = z
      .string()
      .regex(/^[a-z0-9][a-z0-9_-]{0,31}$/)
      .describe("Tab id: lowercase letters, digits, hyphen or underscore, starting with a letter or digit.");
    const tabName = z
      .string()
      .min(1)
      .max(120)
      .describe("Tab name shown in the viewer, trimmed of surrounding whitespace and at most 120 characters.");
    server.registerTool(
      "document_tabs",
      {
        title: "List the tabs of a markdown document",
        annotations: { readOnlyHint: true },
        description: `List the tabs one owned markdown document holds, ordered by position. Requires ${readScope}. Every tab carries its tabId, name, position, publishedSeq and currentRevisionId, which is null for a tab that never published. The main tab always exists and is what every document tool addresses when tabId is omitted; document_tab_create, document_tab_rename, document_tab_reorder and document_tab_delete manage the others. Any artifact kind that is not a markdown document refuses with wrong_kind.`,
        inputSchema: { artifactId: documentIdSchema },
        outputSchema: { artifactId: z.string(), tabs: z.array(tabSchema) },
      },
      async ({ artifactId }) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        const listed = await backend.documentTabs(access.userId, artifactId);
        if (!listed.ok) return documentFailure(listed, artifactId);
        return reply({ artifactId, tabs: listed.value });
      },
    );
    server.registerTool(
      "document_tab_create",
      {
        title: "Create a tab on a markdown document",
        description: `Create one tab on an owned markdown document and answer it with an empty draft, sequence 0 and no published revision. Requires ${scope}. tabId names the tab every other document tool then takes; the main tab is created with the document and is never created again, so a tabId already in use refuses with tab_exists. position places the tab among the others and is appended last when omitted; a negative or fractional position refuses with tab_position_invalid. A name that trims to nothing or exceeds 120 characters refuses with tab_name_invalid. Creating a tab touches no other tab: the document keeps its text, sequence and published revision.`,
        inputSchema: {
          artifactId: documentIdSchema,
          tabId: tabIdRequired,
          name: tabName,
          position: z.number().int().min(0).optional(),
        },
        outputSchema: tabSchema,
      },
      async ({ artifactId, tabId, name, position }) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        const created = await backend.documentTabCreate({
          artifactId,
          ownerId: access.userId,
          tabId,
          name,
          position,
        });
        if (!created.ok) return documentFailure(created, artifactId);
        return reply(created.value);
      },
    );
    server.registerTool(
      "document_tab_rename",
      {
        title: "Rename a tab of a markdown document",
        description: `Rename one tab of an owned markdown document, the main tab included, and answer the tab with its new name. Requires ${scope}. Only the name changes: the tab keeps its id, position, draft sequence and published revision. A name that trims to nothing or exceeds 120 characters refuses with tab_name_invalid, and a tabId the document does not hold refuses with unknown_tab.`,
        inputSchema: { artifactId: documentIdSchema, tabId: tabIdRequired, name: tabName },
        outputSchema: tabSchema,
      },
      async ({ artifactId, tabId, name }) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        const renamed = await backend.documentTabRename({ artifactId, ownerId: access.userId, tabId, name });
        if (!renamed.ok) return documentFailure(renamed, artifactId);
        return reply(renamed.value);
      },
    );
    server.registerTool(
      "document_tab_reorder",
      {
        title: "Reorder the tabs of a markdown document",
        description: `Set the order of every tab of an owned markdown document and answer them in that order. Requires ${scope}. tabIds must name every tab the document holds exactly once, so a list that misses a tab, repeats one or names one that does not exist refuses with tab_list_mismatch and changes nothing. Positions are rewritten from 0 in the order given; no tab content, sequence or published revision changes.`,
        inputSchema: {
          artifactId: documentIdSchema,
          tabIds: z.array(tabIdRequired).min(1).max(50),
        },
        outputSchema: { artifactId: z.string(), tabs: z.array(tabSchema) },
      },
      async ({ artifactId, tabIds }) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        const reordered = await backend.documentTabReorder({ artifactId, ownerId: access.userId, tabIds });
        if (!reordered.ok) return documentFailure(reordered, artifactId);
        return reply({ artifactId, tabs: reordered.value });
      },
    );
    server.registerTool(
      "document_tab_delete",
      {
        title: "Delete a tab of a markdown document",
        description: `Delete one tab of an owned markdown document together with its draft, pending operations and tab-scoped revisions; the stored revision objects it held are removed as well. Requires ${scope}. The reply names the artifact and the deleted tab. The main tab is fixed and refuses with main_tab_is_fixed, and a document never loses its last tab, so that refuses with last_tab_is_fixed; a tabId the document does not hold refuses with unknown_tab and removes nothing.`,
        inputSchema: { artifactId: documentIdSchema, tabId: tabIdRequired },
        outputSchema: { artifactId: z.string(), tabId: z.string() },
      },
      async ({ artifactId, tabId }) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        const deleted = await backend.documentTabDelete({ artifactId, ownerId: access.userId, tabId });
        if (!deleted.ok) return documentFailure(deleted, artifactId);
        return reply(deleted.value);
      },
    );

    const sceneRefusalOf = (body: SceneRefusalBody, context?: { tool: string; request: RecoveryRequest }): ToolReply => {
      const { error, message, ...extra } = body;
      return refusal(
        error,
        message,
        extra,
        context === undefined ? undefined : recoveryFor(context.tool, { error, message, ...extra }, context.request),
      );
    };
    const currentSceneOf = (userId: string, artifactId: string): Promise<Scene | SceneV2 | null> =>
      sceneCurrentOf(backend, userId, artifactId);
    server.registerTool(
      "scene_outline",
      {
        title: "Outline a canvas scene",
        annotations: { readOnlyHint: true },
        description: `Return the frame index of one owned canvas's current draft: one entry per frame with its id, name, node count, bbox and delivery mark, plus htmlBytes for an artboard whose HTML travels inside the scene, the scene format version, the number of loose canvas-level nodes, the design pages with their frame and note counts, the guides spec, and — once the design marks a delivery — the handoff with its start frame, notes, the tally of approved, exploratory and undecided frames and the portable summary text the export embeds, plus the draft sequence — never the node bodies or the artboard HTML itself, so a canvas with hundreds of nodes costs one line per frame. Requires ${readScope}. The frame ids are what scene_read accepts; looseNodeCount is the size of the canvas level scene_read answers without a frameId; htmlBytes is what scene_read can deliver with includeHtml; any artifact kind that is not a canvas refuses with wrong_kind.`,
        inputSchema: sceneOutlineInput.shape,
      },
      async ({ artifactId }) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        const outcome = await sceneOutlineOf(backend, { artifactId, ownerId: access.userId });
        if (!outcome.ok) return sceneRefusalOf(outcome.refusal);
        return replyWith(outcome.value as unknown as Record<string, unknown>, {
          external: ["frames[].name", "pages[].name", "delivery.notes"],
        });
      },
    );
    server.registerTool(
      "artifact_get_scene",
      {
        title: "Render a canvas or deck for the host viewer",
        annotations: { readOnlyHint: true },
        description: `Render one owned canvas or deck's current draft as a complete HTML document, the same document the instance's own viewer serves: a canvas arrives as one surface with its frames, a frame index and a fit control, a deck as one slide at a time with back, forward and the slide list, so a host draws the design instead of the scene JSON. Requires ${readScope}. The document names a single image origin, the instance's own, and an image the artifact does not own draws as a placeholder, so nothing else is ever fetched. Read it with artifact_get when the bytes matter; any artifact kind that is not a canvas or a deck refuses with wrong_kind.`,
        inputSchema: { artifactId: documentIdSchema },
      },
      async ({ artifactId }) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        const render = options.sceneDocument;
        if (render === undefined) return refusal("unavailable", "scene_document_renderer_unavailable", { artifactId });
        const loaded = await loadScene(backend, access.userId, artifactId);
        if (!loaded.ok) return sceneRefusalOf(loaded.refusal);
        return reply({
          artifactId,
          revisionId: loaded.value.revisionId,
          kind: loaded.value.kind,
          documentHtml: await render({
            artifactId,
            kind: loaded.value.kind,
            scene: loaded.value.scene,
            userId: access.userId,
          }),
        });
      },
    );
    server.registerTool(
      "scene_system",
      {
        title: "Read a canvas design system",
        annotations: { readOnlyHint: true },
        description: `Read one owned Design's design system: the colour, font-size and spacing tokens with the values they resolve to, the CSS variables the sealed bridge declares inside every artboard, and each named component with the element locators and styles it applies plus the ids and names of the proposals that apply it, so a change to the common definition can be judged before it is made. Requires ${readScope}. A Design with no system answers empty lists, and any artifact kind that is not a canvas refuses with wrong_kind. The tokens and components this answers are what set_system writes and what apply_component binds, so a new artboard created for the same Design can be styled with the system instead of inventing new colours and sizes.`,
        inputSchema: sceneSystemInput.shape,
      },
      async ({ artifactId }) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        const outcome = await sceneSystemOf(backend, { artifactId, ownerId: access.userId });
        if (!outcome.ok) return sceneRefusalOf(outcome.refusal);
        return replyWith(outcome.value as unknown as Record<string, unknown>, {
          external: ["tokens[].name", "components[].name", "components[].entries[]"],
        });
      },
    );
    server.registerTool(
      "scene_read",
      {
        title: "Read one canvas frame or the canvas level",
        annotations: { readOnlyHint: true },
        description: `Read one frame of one owned canvas's current draft — its id, name, geometry, bbox, nodes and delivery mark — or, with no frameId, the canvas level: the loose nodes that belong to no frame, answered as canvas { nodeCount, nodes }. Both narrow to nodeIds when given. Requires ${readScope}. An artboard frame never returns its whole HTML by default: it answers mode, htmlSha256 and htmlBytes instead, and the html itself only when it fits the read window or includeHtml is true; includeHtml:false always omits it. Set includeElements to read the element tree of that inline artboard instead: the node ids edit_artboard addresses, each element's tag, text, attributes and content digest, with no geometry, because a box comes from the browser that laid the document out; elementId narrows the same read to one subtree, and a tree over the read window refuses with too_large so the read is narrowed instead of truncated. A v1 artboard answers its source { artifactId, revisionId, mode } and sourceState instead. One read returns at most ${MAX_SCENE_READ_NODES} nodes and at most ${MAX_SCENE_READ_BYTES} bytes of frame or canvas JSON; a wider request refuses with too_large and its named reason instead of truncating, so narrow it with nodeIds or read another frame. An id the scene does not hold refuses with unknown_frame or unknown_node, and any artifact kind that is not a canvas refuses with wrong_kind.`,
        inputSchema: sceneReadInput.shape,
      },
      async ({ artifactId, frameId, nodeIds, includeHtml, includeElements, elementId }) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        const outcome = await sceneReadOf(backend, {
          artifactId,
          ownerId: access.userId,
          frameId,
          nodeIds,
          includeHtml,
          includeElements,
          elementId,
        });
        if (!outcome.ok) return sceneRefusalOf(outcome.refusal);
        return replyWith(outcome.value as unknown as Record<string, unknown>, {
          external: [
            "frame.name",
            "frame.html",
            "frame.nodes[].text",
            "canvas.nodes[].text",
            "frame.elements.roots[].text",
          ],
        });
      },
    );
    server.registerTool(
      "scene_apply",
      {
        title: "Apply operations to a canvas scene",
        description: `Apply a batch of id-addressed operations to one owned canvas in one atomic call, instead of resending the scene. Requires ${scope}. baseSeq is the draft sequence you read; a stale one refuses with concurrent_edit and the current sequence, and nothing is written. idempotencyKey names the operation: the same key with the same batch replays the stored outcome without applying it twice, and reusing it with a different batch refuses with request_payload_mismatch and writes nothing. Operations: add_frame, update_frame, edit_artboard, remove_frame, add_node, update_node, move_node, reorder_node, remove_node, add_canvas_node, update_canvas_node, move_canvas_node, reorder_canvas_node, remove_canvas_node, add_page, update_page, remove_page, reorder_page, set_system, set_scene_delivery, apply_component, remove_component and replace_scene (the escape hatch that replaces the whole scene). Delivery marks what the handoff carries: a frame takes an optional delivery of "approved" or "exploratory" through add_frame or an update_frame props.delivery, null clears it, and set_scene_delivery stores the scene handoff — startFrameId, the frame the reviewer opens first, and notes — or removes it with null; a startFrameId the scene does not hold refuses with invalid_delivery and names it, one that names a frame with no mark refuses with delivery_start_frame_unmarked, and clearing the mark of the start frame refuses the same way, so a start is never silently replaced by another proposal; scene_outline reads back every mark. Three of them carry the Design's shared system: set_system stores the whole token and component set, or removes it with null; apply_component binds one named component preset to an artboard frame — including an artboard whose HTML travels inside the scene, which stores the html digest on its overrides — and remove_component unbinds it. A component is a named preset of element locators and styles, never shared markup: the sealed bridge applies it inside every artboard that names it, an element edit stored on one proposal wins over the preset for the style properties it sets and keeps the rest of the preset for that element, so changing the preset reaches every instance and still updates the properties a local edit does not fix. A token value inside a style is written as {"token":"<id>"} and resolves when the artboard renders, so changing the token reaches every proposal that references it without touching the source HTML, and removing a token strips the references it leaves behind. scene_system reads the whole system and where each component is used. edit_artboard edits the elements inside one inline artboard instead of resending its HTML: it takes the frameId, the htmlDigest the read reported as htmlSha256, and a batch of element operations — patch (inline-style and text), content, tag, insert, duplicate, remove and move — addressed by the node ids scene_read reports, and it stores the bytes the editor's own serializer would produce for the same batch. Its refusals are typed: invalid_artboard_operation carries the artboard reason, the index of the failing element operation and the node it named; stale_artboard carries the currentHtmlDigest, because the HTML changed since it was read and the right move is to read again instead of guessing; invalid_html_digest refuses a digest that is not a sha256; artboard_html_too_large refuses a result over the per-artboard cap; frame_locked refuses a change to a locked artboard; and a v1 scene, a frame with nodes, or an artboard whose HTML travels in a source revision refuses with legacy_format, artboard_html_conflict or unsupported_artboard_source. A batch that changes no byte reports the same digest and leaves the stored HTML exactly as it was, so re-sending it is safe, and one failing element operation refuses the whole call without writing the draft or freezing a snapshot. The eight frame operations address a node inside one frame; the five canvas operations address a loose node that belongs to no frame, and they are the only way to create, move, restack or delete that canvas level; the page operations group frames and notes into design pages without moving geometry. A frame carries an optional page and an optional locked flag: while locked is true, moving or removing it, or moving or removing one of its nodes, refuses with frame_locked, while text, fill and style updates stay allowed. A frame is either an artboard with html (plus mode "fixed" or "fluid") or a frame with nodes, never both: add_frame and update_frame take html and mode only on a v2 scene, a frame with html that also carries nodes refuses with artboard_html_conflict, html on a v1 scene refuses with legacy_format, and an html that is empty, not UTF-8 or over the per-artboard or per-scene cap refuses with invalid_artboard_html, artboard_html_too_large or artboard_total_too_large; props.page moves an artboard between pages, remove_page refuses a page that still holds frames or notes with page_not_empty and refuses the last page of a v2 Design with last_page. An artboard frame takes an optional isInteractive boolean that marks it as meant to be used, not only looked at: absent reads as false, the viewer still offers Play on every artboard, and a non-boolean or a flag on a frame with nodes refuses with invalid_interactivity. A loose canvas node carries an optional page and an optional annotation (kind title or note, with the frame ids a title explains), so notes live on the canvas level and never inside a frame. A batch is all-or-nothing: a failing operation refuses with invalid_operation, its opIndex, the named reason and the unchanged scene. The reply carries the new sequence, how many operations applied, the computed box of every touched frame node so the result can be judged without pixels, the violations the scene engine reports, and whether this call froze a snapshot: published reports whether it froze one and revisionId names it. The reply separates the two steps: seq is the sequence this batch was stored at, publishedSeq is the last published one, and publish is "published" when this call froze a snapshot, "pending" while one is not due, and "failed" when the draft was stored but the snapshot could not be written, with publishFailure naming the cause. A loose canvas node is reported in no box, because a box is absolute scene geometry inside a named frame; read the canvas level with scene_read and no frameId to see one.`,
        inputSchema: sceneApplyInput.shape,
        outputSchema: {
          artifactId: z.string(),
          baseSeq: z.number().int(),
          url: z.string().optional(),
          seq: z.number().int(),
          applied: z.number().int(),
          replayed: z.boolean(),
          published: z.boolean(),
          revisionId: z.string().nullable(),
          publishedSeq: z.number().int(),
          publish: z.enum(["published", "pending", "failed"]),
          publishFailure: z.string().nullable(),
          boxes: z.array(
            z.object({
              id: z.string(),
              frameId: z.string(),
              x: z.number(),
              y: z.number(),
              w: z.number(),
              h: z.number(),
            }),
          ),
          violations: z.array(z.looseObject({ reason: z.string(), path: z.string() })),
        },
      },
      async (input) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        const outcome = await sceneApplyOf(
          backend,
          { ownerId: access.userId, authorKind: "agent", authorId: access.userId },
          {
            artifactId: input.artifactId,
            baseSeq: input.baseSeq,
            idempotencyKey: input.idempotencyKey,
            ops: input.ops as SceneOperation[],
          },
        );
        if (!outcome.ok)
          return sceneRefusalOf(outcome.refusal, {
            tool: "scene_apply",
            request: {
              artifactId: input.artifactId,
              ...(editedFrameId(input.ops) === undefined ? {} : { frameId: editedFrameId(input.ops) }),
            },
          });
        return reply({ ...outcome.value, ...viewerLink(input.artifactId) });
      },
    );

    server.registerTool(
      "asset_upload",
      {
        title: "Attach one raster asset to an artifact",
        description: `Store one raster image once, by its content address, and reference it from one owned artifact: the reply's sha256 is the digest a canvas scene's image node names. Requires ${scope}. contentType must be image/png, image/jpeg, image/webp or image/gif; svg is refused on purpose. contentBase64 decodes to at most ${MAX_MCP_ASSET_BYTES} bytes (${Math.floor(MAX_MCP_ASSET_BYTES / 1024)} KiB), the largest asset the MCP request body can carry in one call: a bigger payload refuses with too_large and its maxBytes, so downscale the image instead of sending it. The server decodes and hashes the bytes itself, so re-sending identical bytes answers the same digest and stores no second object.`,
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
          return refusal(
            stored.kind,
            stored.reason,
            stored.maxBytes === undefined ? {} : { maxBytes: stored.maxBytes },
          );
        return reply({
          sha256: stored.value.sha256,
          sizeBytes: stored.value.sizeBytes,
          contentType: stored.value.contentType,
        });
      },
    );

    const commentGate = async (
      query: McpExecutor,
      userId: string,
      artifactId: string,
      lock = false,
    ): Promise<McpCommentDocument | ToolReply> => {
      if (!UUID_RE.test(artifactId))
        return refusal("invalid_artifact_id", "artifactId must be a canonical lowercase uuid (8-4-4-4-12 hex)");
      const row = await commentDocument(query as unknown as McpExecutor, userId, artifactId, "owner", lock);
      if (!row) return refusal("not_found", "artifact_not_visible_to_owner");
      if (row.deletedAt) return refusal("gone", "artifact_deleted");
      return row;
    };
    const mutateComment = async (
      userId: string,
      artifactId: string,
      action: (client: McpExecutor, doc: McpCommentDocument) => Promise<ToolReply>,
    ): Promise<ToolReply> => {
      return commentTransaction(async (tx) => {
        const gate = await commentGate(tx, userId, artifactId, true);
        const result = "content" in gate ? gate : await action(tx, gate);
        if (result.isError) throw new RollbackReply(result);
        return result;
      });
    };
    const bodyError = (body: string): ToolReply | undefined => {
      if (!body.trim()) return refusal("validation", "body_required");
      if (Array.from(body).length > MAX_COMMENT_BODY)
        return refusal("too_large", "comment_body_exceeds_cap", { maxCharacters: MAX_COMMENT_BODY });
    };
    const findStored = async (
      client: McpExecutor,
      artifactId: string,
      commentId: string,
    ): Promise<McpCommentRow | ToolReply> => {
      if (!UUID_RE.test(commentId)) return refusal("validation", "commentId must be a canonical lowercase uuid");
      const row = await backendFindComment(client, artifactId, commentId);
      return row ?? refusal("comment_not_found", "comment_not_found");
    };
    const insertStored = async (
      client: McpExecutor,
      artifactId: string,
      userId: string,
      parentId: string | null,
      anchor: AnyCommentAnchor | null,
      revisionId: string | null,
      body: string,
    ): Promise<ToolReply> => {
      const inserted = await insertComment(client, {
        artifactId,
        authorId: userId,
        parentId,
        anchor,
        revisionId,
        body,
      });
      return reply({ id: inserted.id });
    };
    const artifactIdSchema = z.string().min(1).max(100);
    const commentIdSchema = z.string().min(1).max(100);
    server.registerTool(
      "artifact_list_comments",
      {
        title: "List comment threads",
        annotations: { readOnlyHint: true },
        description: `List an owned document's roots with ordered nested replies, including anchors, bodies and resolution timestamps. Requires ${readScope}; comments create no document revisions. Authors are returned as { id, name, image } and never expose email addresses. A canvas thread also carries orphaned, true when the node its anchor names is no longer in the current scene.`,
        inputSchema: { artifactId: artifactIdSchema },
      },
      async ({ artifactId }) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        const gate = await commentGate(undefined, access.userId, artifactId);
        if ("content" in gate) return gate;
        const rows = await listComments(undefined, artifactId, false);
        const scene = acceptsSceneAnchors(gate.kind) ? await currentSceneOf(access.userId, artifactId) : null;
        const identities = scene === null ? {} : sceneArtboardIdentitiesOf(scene);
        const readable = new Map<string, boolean>();
        if (scene !== null) {
          const sources = new Set(
            rows.flatMap((row) => {
              const entry = row.anchor;
              const sourceId = isArtboardAnchor(entry) ? artboardAnchorSourceIdOf(identities[entry.boardId]) : null;
              return sourceId === null ? [] : [sourceId];
            }),
          );
          await Promise.all(
            [...sources].map(async (sourceId) => {
              const source = await backend.commentDocument(undefined, access.userId, sourceId, "shared");
              readable.set(sourceId, artboardSourceIsReadable(source));
            }),
          );
        }
        const readableSource = (sourceId: string): boolean => readable.get(sourceId) === true;
        const redact = (anchor: unknown): unknown => {
          if (!isArtboardAnchor(anchor)) return anchor;
          return artboardAnchorNeedsRedactionOf(identities[anchor.boardId], anchor, readableSource)
            ? redactArtboardAnchor(anchor)
            : anchor;
        };
        return replyWith(
          {
            comments: rows
              .filter((row) => row.parentId === null)
            .map((row) => ({
              ...serializeComment(row, undefined, redact),
              ...(scene === null ? {} : { orphaned: sceneAnchorIsOrphaned(scene, row.anchor) }),
                replies: rows
                  .filter((child) => child.parentId === row.id)
                  .map((child) => ({ ...serializeComment(child, row.anchor, redact), replies: [] })),
              })),
          },
          { external: ["comments[].body", "comments[].anchor.quotedText", "comments[].anchor.textHint"] },
        );
      },
    );
    server.registerTool(
      "artifact_add_comment",
      {
        title: "Comment on a document anchor",
        description: `Add a root comment to an owned document at a discriminated anchor. Requires ${scope}. Markdown accepts { kind: 'text-range', startLine, startCol, endLine, endCol, quotedText } with 1-indexed UTF-16 columns, end-exclusive, and quotedText matching the CURRENT source exactly, or { kind: 'block', blockId, offset, quotedText } with offset counted inside that block's own content; html accepts { kind: 'element', selector, point: { x, y } in 0..1, textHint (max 120 chars), viewportWidth } and { kind: 'page-point', x in 0..1, y in pixels, viewportWidth }; a canvas accepts { kind: 'board-point', boardId, nodeId, x, y } with x and y normalized 0..1 inside that node, so the pin survives the node moving or resizing, { kind: 'artboard-point', boardId, revisionId, selector, textHint, x, y } for a change request inside a live artboard, accepted only while the frame still pins that source revision (unknown_frame, unknown_source, revision_mismatch, source_unavailable), and { kind: 'interior-point', frameId, nodeId, tag, digest, point: { x, y } } for a thread on an element inside a live artboard, where tag is the element tag, digest is the element content the thread saw and point is a ratio of that element box: a unique digest elsewhere is a move, the same tag on the route with another digest reports target_changed, and a different tag on the route with no matching digest anywhere resolves the thread automatically (it stays as resolved history). Nonblank body: at most ${MAX_COMMENT_BODY} Unicode characters; quote: at most ${MAX_COMMENT_QUOTE}. Refuses malformed anchors with validation, an anchor the document kind does not accept with unsupported_anchor_kind, a node the current scene does not hold with unknown_node, changed quotes with anchor_mismatch, and a block the current draft does not hold or a quote missing from that offset with unknown_block.`,
        inputSchema: {
          artifactId: artifactIdSchema,
          anchor: commentAnchorSchema,
          body: z.string(),
        },
      },
      async ({ artifactId, anchor, body }) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        return mutateComment(access.userId, artifactId, async (client, doc) => {
          const rejected = bodyError(body);
          if (rejected) return rejected;
          if (!anchorKindAllowed(doc.kind, anchor.kind))
            return refusal("unsupported_anchor_kind", "unsupported_anchor_kind", {
              acceptedKinds: anchorKindsForDocument(doc.kind),
            });
          const revision = await currentRevision(client, artifactId, true);
          if (!revision) return refusal("not_found", "revision_not_found");
          if (anchor.kind === "block") {
            const opened = await openDocument(access.userId, artifactId);
            if ("content" in opened) return opened;
            const aligned = await alignedBlocks(access.userId, artifactId, opened.text);
            if ("content" in aligned) return aligned;
            const named = aligned.pairs.find((entry) => entry.row.blockId === anchor.blockId);
            if (named === undefined || !blockAnchorIsCurrent(named.block.content, anchor))
              return refusal("unknown_block", "anchor_block_is_not_live", {
                artifactId,
                blockId: anchor.blockId,
              });
          }
          if (anchor.kind === "text-range") {
            if (Array.from(anchor.quotedText).length > MAX_COMMENT_QUOTE)
              return refusal("too_large", "comment_quote_exceeds_cap", { maxCharacters: MAX_COMMENT_QUOTE });
            const read = await getRevisionBytes({ storageKey: revision.storageKey, maxBytes: MAX_ARTIFACT_BYTES });
            if (!read.ok) return refusalOf(read);
            const decoded = decodeMarkdownText(read.value.bytes);
            if (!decoded.ok) return refusal("not_valid_utf8_markdown", "stored markdown bytes are not valid UTF-8");
            const selected = anchorText(decoded.text, anchor);
            if (selected === null) return refusal("validation", "invalid_anchor");
            if (selected !== anchor.quotedText) return refusal("anchor_mismatch", "anchor_mismatch");
          }
          if (isSceneAnchor(anchor)) {
            const loaded = await loadScene(backend, access.userId, artifactId);
            if (!loaded.ok) return sceneRefusalOf(loaded.refusal);
            if (sceneAnchorRefusal(loaded.value.scene, anchor) !== null)
              return refusal("unknown_node", "anchor_node_is_not_in_the_scene", {
                artifactId,
                nodeId: anchor.nodeId,
              });
          }
          if (isArtboardAnchor(anchor)) {
            const loaded = await loadScene(backend, access.userId, artifactId);
            if (!loaded.ok) return sceneRefusalOf(loaded.refusal);
            const identity = sceneArtboardIdentitiesOf(loaded.value.scene)[anchor.boardId];
            if (!loaded.value.scene.frames.some((candidate) => candidate.id === anchor.boardId))
              return refusal("unknown_frame", "anchor_frame_is_not_in_the_scene", {
                artifactId,
                boardId: anchor.boardId,
              });
            if (identity === undefined)
              return refusal("unknown_source", "anchor_frame_has_no_artboard", {
                artifactId,
                boardId: anchor.boardId,
              });
            const anchorRefusal = artboardAnchorRefusalOf(identity, anchor);
            if (anchorRefusal !== null)
              return refusal(
                anchorRefusal,
                anchorRefusal === "revision_mismatch"
                  ? "anchor_revision_is_not_the_pinned_source"
                  : "anchor_names_no_artboard_content",
                {
                  artifactId,
                  boardId: anchor.boardId,
                  ...(anchor.revisionId === undefined ? {} : { revisionId: anchor.revisionId }),
                },
              );
            const sourceId = pinnedArtboardAnchorSourceOf(identity, anchor);
            if (sourceId !== null) {
              const sourceDocument = await backend.commentDocument(client, access.userId, sourceId, "shared");
              if (!artboardSourceIsReadable(sourceDocument))
                return refusal("source_unavailable", "source_is_not_readable", {
                  artifactId,
                  sourceArtifactId: sourceId,
                });
            }
          }
          return insertStored(client, artifactId, access.userId, null, anchor, revision.id, body);
        });
      },
    );
    server.registerTool(
      "artifact_reply_comment",
      {
        title: "Reply to a comment thread",
        description: `Reply to an owned document's root comment with body only (nonblank, at most ${MAX_COMMENT_BODY} Unicode characters). Requires ${scope}. Replies carry no anchor and inherit their root's context, even if outdated; replying to a reply refuses with nested_reply.`,
        inputSchema: { artifactId: artifactIdSchema, commentId: commentIdSchema, body: z.string() },
      },
      async ({ artifactId, commentId, body }) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        return mutateComment(access.userId, artifactId, async (client) => {
          const rejected = bodyError(body);
          if (rejected) return rejected;
          const parent = await findStored(client, artifactId, commentId);
          if (!("id" in parent)) return parent;
          if (parent.parentId !== null) return refusal("nested_reply", "nested_reply", { status: 400 });
          return insertStored(client, artifactId, access.userId, parent.id, null, null, body);
        });
      },
    );
    for (const operation of ["resolve", "unresolve"] as const) {
      server.registerTool(
        `artifact_${operation}_comment`,
        {
          title: `${operation === "resolve" ? "Resolve" : "Unresolve"} a markdown comment thread`,
          description: `Set or clear resolvedAt on an owned markdown document's root comment. Requires ${scope}. Replies refuse with reply_is_not_root (status 400).`,
          inputSchema: { artifactId: artifactIdSchema, commentId: commentIdSchema },
        },
        async ({ artifactId, commentId }) => {
          const access = allow(scope);
          if (!access.ok) return access.reply;
          return mutateComment(access.userId, artifactId, async (client) => {
            const row = await findStored(client, artifactId, commentId);
            if (!("id" in row)) return row;
            if (row.parentId !== null) return refusal("reply_is_not_root", "reply_is_not_root", { status: 400 });
            await setCommentResolved(client, commentId, operation === "resolve", access.userId);
            return reply({ id: commentId });
          });
        },
      );
    }

    return server;
  };
}

const serializeComment = (
  row: McpCommentRow,
  inheritedAnchor?: unknown,
  redact: (anchor: unknown) => unknown = (anchor) => anchor,
) => {
  const anchor = redact(row.anchor ?? inheritedAnchor ?? null) as AnyCommentAnchor | null;
  return {
    id: row.id,
    parentId: row.parentId,
    authorId: row.authorId,
    author: { id: row.authorId, name: row.authorName ?? "", image: row.authorImage ?? null },
    anchor,
    body: row.body,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
};
