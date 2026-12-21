import { randomUUID } from "node:crypto";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { ARTIFACT_KINDS, acceptsTextOperations, rendersInlineMarkdown, rendersScene } from "@artiflow/domain/kinds";
import type { DocV2State } from "@artiflow/domain/doc-v2";
import { commentTabOf, commentsOnTab, storedCommentTab } from "@artiflow/domain/comment-tabs";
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
import {
  docV2ImageDigests,
  renderDocV2Docx,
  renderDocV2ExportHtml,
  renderDocV2Markdown,
  renderDocV2PlainText,
  selectDocV2State,
} from "@artiflow/domain/doc-v2-export";
import { exportFileStem, renderDocumentExport, selectMarkdownText } from "@artiflow/domain/document-export";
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
  type ArtboardPointAnchor,
  type BlockAnchor,
  type SceneAnchor,
  type TextRangeAnchor,
} from "@artiflow/domain/comment-anchors";
import { commentAnchorSchema } from "@artiflow/contracts/comments";
import { sceneArtboardIdentitiesOf } from "@artiflow/domain/scene-artboard";
import { MCP_SERVER_INFO, type McpClaims } from "./claims.ts";
import { HOWTO_INSTRUCTIONS, HOWTO_LISTING, HOWTO_TOPICS } from "./howto-topics.ts";
import { refusalTopicOf } from "./refusal-guides.ts";
import { parseDocumentFormatVersion } from "@artiflow/domain/doc-readers";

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
import {
  docV2ApplyInput,
  docV2ApplyOf,
  docV2DecideInput,
  docV2HistoryInput,
  docV2ReadInput,
  docV2ReadOf,
  docV2RestoreInput,
  docV2SuggestInput,
  docV2SuggestionsInput,
  docV2VersionCreateInput,
  type DocV2ApplyHandler,
  type DocV2HistoryHandlers,
  type DocV2RefusalBody,
  type DocV2SuggestionHandlers,
  type DocV2WriteTransport,
} from "./doc-v2-tools.ts";
import {
  documentOpSchema,
  editAnnounceInputSchema,
  editAnnounceOutputSchema,
  generationBatchOutputSchema,
  generationBlockSchema,
  generationGetInputSchema,
  generationSnapshotOutputSchema,
  generationStartInputSchema,
  generationUpdateInputSchema,
} from "./generation-tools.ts";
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
  reservationId?: string;
  unavailable?: readonly { reservationId: string; reason: string }[];
  remaining?: readonly string[];
  generation?: unknown;
  replayed?: boolean;
  retryable?: boolean;
  currentProgressSeq?: number;
  status?: string;
  projection?: unknown;
  formatVersion?: unknown;
  expectedFormatVersion?: number;
  actualFormatVersion?: number;
};

class RollbackReply extends McpRollback<ToolReply> {}

const refusal = pkgRefusal;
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
const markdownVersionRefusal = (
  row: { kind: string; formatVersion?: number | null },
  artifactId: string,
): ToolReply | null => {
  if (!acceptsTextOperations(row.kind)) return null;
  const parsed = parseDocumentFormatVersion(row.formatVersion ?? 1);
  if (!parsed.ok)
    return refusal("validation", "unsupported_document_version", {
      artifactId,
      ...(parsed.error.formatVersion === undefined ? {} : { formatVersion: parsed.error.formatVersion }),
    });
  if (parsed.value !== 1)
    return refusal("validation", "version_mismatch", {
      artifactId,
      expectedFormatVersion: 1,
      actualFormatVersion: parsed.value,
    });
  return null;
};
const objectRecord = (value: unknown): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  if (typeof value === "object" && value !== null) for (const [key, entry] of Object.entries(value)) out[key] = entry;
  return out;
};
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

export type MarkdownDocumentInput = { text: string; revisionNumber: number; sha256: string };

export type MarkdownDocumentRender = (input: MarkdownDocumentInput) => string;

export type DocumentPdfImageResolver = (image: {
  nodeId: string;
  sha256: string;
  alt: string;
  caption: string | null;
}) => { kind: "authorized"; src: string } | { kind: "unavailable" };
export type DocumentPdfRenderInput = {
  text: string;
  title: string;
  docV2?: DocV2State;
  resolveImage?: DocumentPdfImageResolver;
};
export type DocumentPdfRenderOutcome =
  | { ok: true; pdf: Uint8Array }
  | { ok: false; error: "too_large" | "unavailable" | "validation"; reason: string; detail?: Record<string, unknown> };
export type DocumentPdfRender = (input: DocumentPdfRenderInput) => Promise<DocumentPdfRenderOutcome>;
export type DocumentExportImagesResolver = (input: {
  userId: string;
  artifactId: string;
  digests: readonly string[];
}) => Promise<ReadonlyMap<string, string>>;

export type ArtifactToolOptions = {
  backend: McpBackend;
  viewerHtml: () => string;
  sceneDocument?: SceneDocumentRender;
  markdownDocument?: MarkdownDocumentRender;
  documentPdf?: DocumentPdfRender;
  documentExportImages?: DocumentExportImagesResolver;
  viewerUrl?: (artifactId: string) => string;
  requireScope?: string;
  readScope?: string;
  docV2Write?: DocV2WriteTransport;
  docV2Apply?: DocV2ApplyHandler;
  docV2History?: DocV2HistoryHandlers;
  docV2Suggestions?: DocV2SuggestionHandlers;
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
    generationStart,
    generationGet,
    generationUpdate,
    editAnnounce,
    listNotifications,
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
    const server = new McpServer(MCP_SERVER_INFO, { instructions: HOWTO_INSTRUCTIONS });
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
      "howto",
      {
        title: "Read the Artiflow rules",
        annotations: { readOnlyHint: true },
        description:
          "List the rule topics, or answer one topic's rules: pass topic for a topic a tool names, or refusal.<code> with a code a refusal named. Without topic returns { topics }; with a known topic { id, body }; an unknown topic refuses with unknown_topic and the valid ids. Requires " +
          readScope,
        inputSchema: { topic: z.string().min(1).max(64).optional() },
      },
      async ({ topic }) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        if (topic === undefined) return reply({ topics: HOWTO_LISTING });
        const found = HOWTO_TOPICS.find((entry) => entry.id === topic);
        if (found !== undefined) return reply({ id: found.id, body: found.body });
        const guide = refusalTopicOf(topic);
        if (guide !== undefined) return reply(guide);
        return refusal("unknown_topic", "unknown_topic: " + topic, {
          topics: HOWTO_TOPICS.map((entry) => entry.id),
          hint: "pass refusal.<code> with a code a refusal named, such as the guide a refusal carries",
        });
      },
    );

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
        description: `Verify every staged chunk and commit the upload as a new artifact or, with expectedRevisionId, a compare-and-set revision. kind is "html" (Page, default), "canvas" (Design) or "markdown". For a NEW Doc or Design use artifact_generation_start instead. Returns artifactId, revisionId and url. Requires ${scope}. Rules: howto topic "artifacts".`,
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
        description: `Create from text, or with artifactId and expectedRevisionId commit a compare-and-set revision. kind is "html" (Page, default), "canvas" (Design) or "markdown". For a NEW Doc or Design use artifact_generation_start instead. Returns artifactId, revisionId and url. Larger or binary content uses upload tools. Requires ${scope}. Rules: howto topic "artifacts".`,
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

    server.registerTool(
      "artifact_get",
      {
        title: "Read one artifact revision",
        annotations: { readOnlyHint: true },
        description: `Return one artifact revision as base64: the current revision when revisionId is omitted, or that pinned revision, with kind for routing. metadataOnly answers metadata instead of bytes. Requires ${readScope}. Rules: howto topic "artifacts".`,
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
        const versionRefusal = markdownVersionRefusal(row, input.artifactId);
        if (versionRefusal !== null) return versionRefusal;
        const drafted = input.revisionId === undefined && (rendersScene(row.kind) || acceptsTextOperations(row.kind));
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
          const version = drafted ? await versionStateFor(access.userId, input.artifactId, "published") : undefined;
          return replyWith(objectRecord(metadata), {
            external: ["title"],
            ...(version === undefined ? {} : { version }),
          });
        }
        const read = await getRevisionBytes({ storageKey: row.storageKey as string, maxBytes: MAX_ARTIFACT_BYTES });
        if (!read.ok) return refusalOf(read);
        const envelope = {
          artifactId: input.artifactId,
          revisionId: row.id,
          kind: row.kind,
          sha256: row.sha256,
          sizeBytes: read.value.sizeBytes,
          contentBase64: Buffer.from(read.value.bytes).toString("base64"),
        };
        if (!drafted) return { content: [{ type: "text", text: JSON.stringify(envelope) }] };
        const version = await versionStateFor(access.userId, input.artifactId, "published");
        if (acceptsTextOperations(row.kind)) {
          const decoded = decodeMarkdownText(read.value.bytes);
          if (!decoded.ok)
            return refusal("not_valid_utf8_markdown", "stored markdown bytes are not valid UTF-8", {
              artifactId: input.artifactId,
            });
          const render = options.markdownDocument;
          const documentHtml =
            render === undefined
              ? undefined
              : render({ text: decoded.text, revisionNumber: row.revisionNumber, sha256: row.sha256 });
          return replyWith(
            {
              ...envelope,
              title: row.title,
              revisionNumber: row.revisionNumber,
              ...(documentHtml === undefined ? {} : { documentHtml }),
            },
            { external: ["contentBase64", "documentHtml"], ...(version === undefined ? {} : { version }) },
          );
        }
        return replyWith(envelope, { external: ["contentBase64"], ...(version === undefined ? {} : { version }) });
      },
    );

    server.registerTool(
      "artifact_resolve_link",
      {
        title: "Resume an artifact from its link",
        annotations: { readOnlyHint: true },
        description: `Turn a pasted viewer link into a reference: the artifact, pinned revision, artboard and page, reporting missing ones. link accepts an absolute URL or the /artifact/<id> path with its query. Requires ${readScope}. Rules: howto topic "artifacts".`,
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
        return replyWith(objectRecord(outcome.value), {
          external: ["title", "target.frame.name", "target.page.name"],
        });
      },
    );

    server.registerTool(
      "artifact_update_metadata",
      {
        title: "Rename an artifact",
        description: `Rename one artifact without creating a revision; expectedRevisionId refuses a concurrent commit. Returns title, pointer and revision count. Requires ${scope}. Rules: howto topic "artifacts".`,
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
        return replyWith(objectRecord(result.value), { external: ["title"] });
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
      const versionRefusal = markdownVersionRefusal(row, artifactId);
      if (versionRefusal !== null) return { ok: false, reply: versionRefusal };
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
        description: `Return one markdown artifact as 1-indexed lines: the full document, or the window [from,to] with the edges clamped to the document. Returns the lines. Requires ${readScope}. Rules: howto topic "documents".`,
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
        description: `Apply bounded line operations (replace/insert/delete, 1-indexed, ranges inclusive) to one markdown artifact and commit the result as a new revision. expectedRevisionId is required; returns revisionId, revisionNumber and lineCount. Requires ${scope}. Rules: howto topic "documents".`,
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
        if (!advanced.ok) {
          const versionRefusal =
            advanced.reason === "version_mismatch" || advanced.reason === "unsupported_document_version";
          return refusal(advanced.kind, advanced.reason, {
            ...(versionRefusal ? { artifactId: input.artifactId } : {}),
            ...versionFailureDetail(advanced),
          });
        }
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
      if (failure.reservationId !== undefined) detail.reservationId = failure.reservationId;
      if (failure.unavailable !== undefined) detail.unavailable = failure.unavailable;
      if (failure.remaining !== undefined) detail.remaining = failure.remaining;
      if (failure.generation !== undefined) detail.generation = failure.generation;
      if (failure.replayed !== undefined) detail.replayed = failure.replayed;
      if (failure.retryable !== undefined) detail.retryable = failure.retryable;
      if (failure.currentProgressSeq !== undefined) detail.currentProgressSeq = failure.currentProgressSeq;
      if (failure.status !== undefined) detail.status = failure.status;
      if (failure.projection !== undefined) detail.projection = failure.projection;
      if (failure.formatVersion !== undefined) detail.formatVersion = failure.formatVersion;
      if (failure.expectedFormatVersion !== undefined) detail.expectedFormatVersion = failure.expectedFormatVersion;
      if (failure.actualFormatVersion !== undefined) detail.actualFormatVersion = failure.actualFormatVersion;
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
    const docV2RefusalReply = (
      body: DocV2RefusalBody,
      context?: { tool: string; request: RecoveryRequest },
    ): ToolReply => {
      const { error, message, ...extra } = body;
      return refusal(
        error,
        message,
        extra,
        context === undefined ? undefined : recoveryFor(context.tool, { error, message, ...extra }, context.request),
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
    const documentOp = documentOpSchema;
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
        const operation = objectRecord(proposal.op);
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
    const generationRefusal = (failure: DocumentRefusal): ToolReply => {
      const detail: Record<string, unknown> = {};
      if (failure.currentSeq !== undefined) detail.currentSeq = failure.currentSeq;
      if (failure.opIndex !== undefined) detail.opIndex = failure.opIndex;
      if (failure.blockId !== undefined) detail.blockId = failure.blockId;
      if (failure.currentHash !== undefined) detail.currentHash = failure.currentHash;
      if (failure.currentRev !== undefined) detail.currentRev = failure.currentRev;
      if (failure.reservationId !== undefined) detail.reservationId = failure.reservationId;
      if (failure.unavailable !== undefined) detail.unavailable = failure.unavailable;
      if (failure.remaining !== undefined) detail.remaining = failure.remaining;
      if (failure.generation !== undefined) detail.generation = failure.generation;
      if (failure.replayed !== undefined) detail.replayed = failure.replayed;
      if (failure.retryable !== undefined) detail.retryable = failure.retryable;
      if (failure.currentProgressSeq !== undefined) detail.currentProgressSeq = failure.currentProgressSeq;
      if (failure.status !== undefined) detail.status = failure.status;
      if (failure.projection !== undefined) detail.projection = failure.projection;
      if (failure.formatVersion !== undefined) detail.formatVersion = failure.formatVersion;
      if (failure.expectedFormatVersion !== undefined) detail.expectedFormatVersion = failure.expectedFormatVersion;
      if (failure.actualFormatVersion !== undefined) detail.actualFormatVersion = failure.actualFormatVersion;
      const error = failure.kind === "operation_rejected" ? "invalid_operation" : failure.kind;
      return refusal(error, failure.reason, detail);
    };
    const generationTargetOfInput = (input: {
      sessionId?: string;
      artifactId?: string;
      tabId?: string;
    }):
      | { ok: true; fields: { sessionId?: string; artifactId?: string; tabId?: string } }
      | { ok: false; reply: ToolReply } => {
      const hasSession = typeof input.sessionId === "string" && input.sessionId.length > 0;
      const hasArtifact = typeof input.artifactId === "string" && input.artifactId.length > 0;
      if (hasSession && hasArtifact) return { ok: false, reply: refusal("validation", "generation_target_ambiguous") };
      if (hasSession) return { ok: true, fields: { sessionId: input.sessionId as string } };
      if (hasArtifact)
        return {
          ok: true,
          fields: {
            artifactId: input.artifactId as string,
            ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
          },
        };
      return { ok: false, reply: refusal("validation", "generation_target_required") };
    };
    const generationSnapshotWithUrlSchema = generationSnapshotOutputSchema.extend({
      url: z.string().optional(),
    });
    server.registerTool(
      "artifact_generation_start",
      {
        title: "Start a progressive artifact generation session",
        description: `FIRST call for a NEW markdown document or canvas, BEFORE drafting or research: creates the artifact, first revision, draft at seq 0 and pending reservations from title, kind ("markdown" default or "canvas"), idempotencyKey and outline labels (omit outline if unknown, append later). Returns artifactId, sessionId, draftSeq, reservations, url; apply increments with document_apply or scene_apply. Open the canonical url once unless the client already opened it; if unable, show the clickable link. Requires ${scope}. Rules: howto topic "progressive".`,
        inputSchema: generationStartInputSchema.shape,
        outputSchema: generationSnapshotWithUrlSchema.shape,
      },
      async (input) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        if (generationStart === undefined) return refusal("unavailable", "generation_backend_unavailable");
        const started = await generationStart({
          ownerId: access.userId,
          title: input.title,
          ...(input.kind === undefined ? {} : { kind: input.kind }),
          ...(input.outline === undefined ? {} : { outline: input.outline }),
          idempotencyKey: input.idempotencyKey,
        });
        if (!started.ok) return generationRefusal(started);
        return reply({ ...started.value, ...viewerLink(started.value.artifactId) });
      },
    );
    server.registerTool(
      "artifact_generation_get",
      {
        title: "Read a generation session",
        annotations: { readOnlyHint: true },
        description: `Read one progressive session by artifactId or sessionId (one; tabId optional): returns status, activity, currentIntent, progressSeq, shareableSeq, reservations, draftSeq and url. Reading marks pending reservations with deleted or edited placeholders withdrawn; closed ones never revive. Requires ${readScope}. Rules: howto topic "progressive".`,
        inputSchema: generationGetInputSchema.shape,
        outputSchema: generationSnapshotWithUrlSchema.shape,
      },
      async (input) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        if (generationGet === undefined) return refusal("unavailable", "generation_backend_unavailable");
        const target = generationTargetOfInput(input);
        if (!target.ok) return target.reply;
        const read = await generationGet({ ownerId: access.userId, ...target.fields });
        if (!read.ok) return generationRefusal(read);
        return reply({ ...read.value, ...viewerLink(read.value.artifactId) });
      },
    );
    server.registerTool(
      "artifact_generation_update",
      {
        title: "Update a generation session",
        description: `Update a progressive session (activity, intent, reservations, lifecycle) by artifactId or sessionId with idempotencyKey. Requires ${scope}. Rules: howto topic "progressive".`,
        inputSchema: generationUpdateInputSchema.shape,
        outputSchema: generationSnapshotOutputSchema.extend({
          url: z.string().optional(),
          replayed: z.boolean(),
          reservationsAdded: z.array(z.record(z.string(), z.unknown())),
          reservationsWithdrawn: z.array(z.string()),
        }).shape,
      },
      async (input) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        if (generationUpdate === undefined) return refusal("unavailable", "generation_backend_unavailable");
        const target = generationTargetOfInput(input);
        if (!target.ok) return target.reply;
        const updated = await generationUpdate({
          ownerId: access.userId,
          ...target.fields,
          idempotencyKey: input.idempotencyKey,
          scopes: claims.scopes,
          channel: "mcp",
          ...(input.expectedProgressSeq === undefined ? {} : { expectedProgressSeq: input.expectedProgressSeq }),
          mutation: input.mutation,
        });
        if (!updated.ok) return generationRefusal(updated);
        return reply({ ...updated.value, ...viewerLink(updated.value.artifactId) });
      },
    );
    server.registerTool(
      "artifact_edit_announce",
      {
        title: "Announce where the agent is about to write",
        description: `Announce an agent write in an existing Doc or Design: target insert-block or replace-block (markdown) or add-frame, edit-frame or move-frame (canvas). Returns announcementId that expires in 30s and clears when the batch applies. Requires ${scope}. Rules: howto topic "workflow".`,
        inputSchema: editAnnounceInputSchema.shape,
        outputSchema: editAnnounceOutputSchema.shape,
      },
      async (input) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        if (editAnnounce === undefined) return refusal("unavailable", "edit_announce_backend_unavailable");
        const announced = await editAnnounce({
          ownerId: access.userId,
          artifactId: input.artifactId,
          ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
          target: input.target,
        });
        if (!announced.ok) return generationRefusal(announced);
        return reply(announced.value);
      },
    );
    server.registerTool(
      "document_create",
      {
        title: "Create a markdown document",
        description: `Create a markdown document: text or outline builds the first content. For a NEW Doc use artifact_generation_start instead. Returns the artifact identity, baseSeq for document_apply, pending blocks and notices. Requires ${scope}. Rules: howto topic "documents".`,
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
        description: `Return the block index of one markdown document's draft: one entry per block with its stable id, kind, line, endLine, hash and rev, never the text, plus seq as baseSeq. Requires ${readScope}. Rules: howto topic "documents".`,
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
        description: `Read a bounded window of one markdown document: no arguments answers the outline, blockIds reads complete blocks and from/to numbered lines. Returns blocks or lines with ids, hashes and revision guards. Requires ${readScope}. Rules: howto topic "documents".`,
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
        description: `Find blocks in one markdown document by case-insensitive text substring, by kind, or both. Returns stable ids and line numbers only, with truncated when more matches exist. Requires ${readScope}. Rules: howto topic "documents".`,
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
        return replyWith(
          {
            artifactId,
            tabId: tabId ?? "main",
            seq: opened.seq,
            versionState: draftStateOf(opened),
            matchCount: matches.length,
            truncated: matches.length > bounded.length,
            matches: bounded,
          },
          { external: ["matches[].intent"] },
        );
      },
    );
    server.registerTool(
      "document_diff",
      {
        title: "Diff two sequences of a markdown document",
        annotations: { readOnlyHint: true },
        description: `Compare one markdown document at two sequences and report, per block, whether it was added, removed, changed or moved. Returns ids, lines and the previous id of a changed block, never text. Requires ${readScope}. Rules: howto topic "documents".`,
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
        description: `Apply one atomic batch to a markdown document under baseSeq and idempotencyKey: replace_text, insert_text, delete_range, append_blocks, replace_document and four block ops with ifHash/ifRev. With generation { sessionId, nextIntent?, close? }: only replace_block on distinct live pending reservation ids; reply adds stored and generation. Refusals write nothing. Requires ${scope}. Rules: howto topic "documents".`,
        inputSchema: {
          artifactId: documentIdSchema,
          tabId: tabIdSchema,
          baseSeq: z.number().int().min(0),
          idempotencyKey: z.string().min(1).max(100),
          ops: z.array(documentOp).min(1).max(MAX_DOCUMENT_APPLY_OPS),
          generation: generationBlockSchema.optional(),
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
          stored: z.boolean().optional(),
          generation: generationBatchOutputSchema.optional(),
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
          ...(input.generation === undefined ? {} : { generation: input.generation }),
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
          ...(applied.value.stored === undefined ? {} : { stored: applied.value.stored }),
          ...(applied.value.generation === undefined ? {} : { generation: applied.value.generation }),
        };
        return reply(value);
      },
    );
    server.registerTool(
      "document_v2_read",
      {
        title: "Read structured Docs v2 content",
        annotations: { readOnlyHint: true },
        description: `Read Docs v2: outline, nodes or markdown. Requires ${readScope}. Rules: howto topic "structured-docs".`,
        inputSchema: docV2ReadInput.shape,
      },
      async (input) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        if (backend.docV2Read === undefined)
          return refusal("unavailable", "doc_v2_backend_unavailable", { artifactId: input.artifactId });
        const outcome = await docV2ReadOf(
          { readDraft: (call) => backend.docV2Read!(call) },
          { ...input, caller: { userId: access.userId, scopes: claims.scopes } },
        );
        if (!outcome.ok) return docV2RefusalReply(outcome.refusal);
        return replyWith(outcome.value, {
          external: ["blocks[].textPreview", "entries[].text", "entries[].plainText", "markdown"],
        });
      },
    );
    server.registerTool(
      "document_v2_apply",
      {
        title: "Edit a Docs v2 draft granularly",
        description: `Atomic Docs v2 edit: B2/markdown ops, guards, replay. Requires ${scope}. Rules: howto topic "structured-docs".`,
        inputSchema: docV2ApplyInput.shape,
      },
      async (input) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        const callInput = { ...input, caller: { userId: access.userId, scopes: claims.scopes } };
        const outcome =
          options.docV2Apply !== undefined
            ? await options.docV2Apply(callInput)
            : await docV2ApplyOf(
                options.docV2Write === undefined ? {} : { writeTransport: options.docV2Write },
                callInput,
              );
        if (!outcome.ok)
          return docV2RefusalReply(outcome.refusal, {
            tool: "document_v2_apply",
            request: {
              artifactId: input.artifactId,
              ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
            },
          });
        return reply(outcome.value);
      },
    );
    server.registerTool(
      "document_v2_history",
      {
        title: "Read Docs v2 version and protection history",
        annotations: { readOnlyHint: true },
        description: `Docs v2 version history. Requires ${readScope}. Rules: howto topic "structured-docs".`,
        inputSchema: docV2HistoryInput.shape,
      },
      async (input) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        if (options.docV2History === undefined)
          return refusal("unavailable", "doc_v2_history_unavailable", { artifactId: input.artifactId });
        const outcome = await options.docV2History.list({
          ...input,
          caller: { userId: access.userId, scopes: claims.scopes },
        });
        if (!outcome.ok) return docV2RefusalReply(outcome.refusal);
        const payload: Record<string, unknown> = { ...outcome.value };
        return replyWith(payload, {
          external: [
            "entries[].name",
            "entries[].actor.authorName",
            "version.name",
            "version.actor.authorName",
            "version.tabs[].state.doc",
          ],
        });
      },
    );
    server.registerTool(
      "document_v2_version_create",
      {
        title: "Save a named Docs v2 version",
        description: `Save a named Docs v2 version. Requires ${scope}. Rules: howto topic "structured-docs".`,
        inputSchema: docV2VersionCreateInput.shape,
      },
      async (input) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        if (options.docV2History === undefined)
          return refusal("unavailable", "doc_v2_history_unavailable", { artifactId: input.artifactId });
        const outcome = await options.docV2History.createVersion({
          ...input,
          caller: { userId: access.userId, scopes: claims.scopes },
        });
        if (!outcome.ok) return docV2RefusalReply(outcome.refusal);
        return reply(outcome.value);
      },
    );
    server.registerTool(
      "document_v2_restore",
      {
        title: "Restore or copy a Docs v2 version scope",
        description: `Restore a Docs v2 version scope. Requires ${scope}. Rules: howto topic "structured-docs".`,
        inputSchema: docV2RestoreInput.shape,
      },
      async (input) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        if (options.docV2History === undefined)
          return refusal("unavailable", "doc_v2_history_unavailable", { artifactId: input.artifactId });
        const outcome = await options.docV2History.restore({
          ...input,
          caller: { userId: access.userId, scopes: claims.scopes },
        });
        if (!outcome.ok) return docV2RefusalReply(outcome.refusal);
        return reply(outcome.value);
      },
    );
    server.registerTool(
      "document_v2_suggest",
      {
        title: "Propose granular operations on a Docs v2 draft",
        description: `Store a Docs v2 suggestion: guarded B2 text, attribute, structure and table ops. Requires ${scope}. Rules: howto topic "structured-docs".`,
        inputSchema: docV2SuggestInput.shape,
      },
      async (input) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        if (options.docV2Suggestions === undefined)
          return refusal("unavailable", "doc_v2_suggestions_unavailable", { artifactId: input.artifactId });
        const outcome = await options.docV2Suggestions.create({
          ...input,
          caller: { userId: access.userId, scopes: claims.scopes },
        });
        if (!outcome.ok) return docV2RefusalReply(outcome.refusal);
        return replyWith(outcome.value, {
          external: [
            "author.authorName",
            "original[].text",
            "proposed[].text",
            "current[].text",
            "decidedAuthor.authorName",
          ],
        });
      },
    );
    server.registerTool(
      "document_v2_suggestions",
      {
        title: "List Docs v2 suggestions and grouped review views",
        annotations: { readOnlyHint: true },
        description: `List Docs v2 suggestions with previews, divergence and groups by block, section, category, author or intervention. Requires ${readScope}. Rules: howto topic "structured-docs".`,
        inputSchema: docV2SuggestionsInput.shape,
      },
      async (input) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        if (options.docV2Suggestions === undefined)
          return refusal("unavailable", "doc_v2_suggestions_unavailable", { artifactId: input.artifactId });
        const outcome = await options.docV2Suggestions.list({
          ...input,
          caller: { userId: access.userId, scopes: claims.scopes },
        });
        if (!outcome.ok) return docV2RefusalReply(outcome.refusal);
        return replyWith(outcome.value, {
          external: [
            "suggestions[].author.authorName",
            "suggestions[].original[].text",
            "suggestions[].proposed[].text",
            "suggestions[].current[].text",
            "suggestions[].decidedAuthor.authorName",
          ],
        });
      },
    );
    server.registerTool(
      "document_v2_decide",
      {
        title: "Accept, reject or withdraw a Docs v2 suggestion or group",
        description: `Accept, reject or withdraw one Docs v2 suggestion or group atomically; accept applies guarded ops; idempotencyKey replays safely. Requires ${scope}. Rules: howto topic "structured-docs".`,
        inputSchema: docV2DecideInput.shape,
      },
      async (input) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        if (options.docV2Suggestions === undefined)
          return refusal("unavailable", "doc_v2_suggestions_unavailable", { artifactId: input.artifactId });
        const outcome = await options.docV2Suggestions.decide({
          ...input,
          caller: { userId: access.userId, scopes: claims.scopes },
        });
        if (!outcome.ok)
          return docV2RefusalReply(outcome.refusal, {
            tool: "document_v2_suggestions",
            request: {
              artifactId: input.artifactId,
              ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
              ...(input.suggestionId === undefined ? {} : { suggestionId: input.suggestionId }),
            },
          });
        return reply(outcome.value);
      },
    );
    server.registerTool(
      "document_suggest",
      {
        title: "Propose operations on a markdown document",
        description: `Store a proposal against one markdown document without touching it: ops takes the four block operations document_apply accepts, each with ifHash. Returns suggestionId, status open, asOf and members. Requires ${scope}. Rules: howto topic "documents".`,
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
        description: `List the proposals stored against one markdown document, oldest first; status filters open, accepted, rejected or withdrawn. Returns id, status, author, createdAt, asOf and blocks. Requires ${readScope}. Rules: howto topic "documents".`,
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
        description: `Accept, reject or withdraw one stored suggestion; accept applies its operations through the guarded document_apply batch. Returns decided status and, on accept, sequence, blocks and notices. Requires ${scope}. Rules: howto topic "documents".`,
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
        description: `Snapshot one markdown document's draft and move the published pointer to it in one transaction, so the viewer and public links serve recent edits. Returns revisionId and the covered seqFrom through seqTo. Requires ${scope}. Rules: howto topic "documents".`,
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
        description: `Hand back one markdown document's current draft as a file: markdown, text, html, docx or pdf. Returns file name, mime type, byte count, sha256 and base64 bytes. Requires ${readScope}. Rules: howto topic "documents".`,
        inputSchema: {
          artifactId: documentIdSchema,
          tabId: tabIdSchema,
          format: documentExportFormatSchema,
          selection: z.array(z.string().min(1).max(128)).min(1).max(1_000).optional(),
        },
      },
      async ({ artifactId, tabId, format, selection }) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        const source = await backend.documentSource(access.userId, artifactId, tabId);
        if (!source.ok) return documentFailure(source, artifactId);
        const title = source.value.title ?? "document";
        let bytes: Uint8Array;
        if (source.value.formatVersion === 2 && source.value.docV2 !== undefined) {
          const selected =
            selection === undefined
              ? { ok: true as const, value: source.value.docV2 }
              : selectDocV2State(source.value.docV2, selection);
          if (!selected.ok) return refusal("validation", selected.reason, { artifactId });
          const doc = selected.value;
          const images = new Map<string, string>();
          if ((format === "pdf" || format === "html") && options.documentExportImages !== undefined) {
            const digests = [...docV2ImageDigests(doc)];
            if (digests.length > 0) {
              const resolved = await options.documentExportImages({
                userId: access.userId,
                artifactId,
                digests,
              });
              for (const [sha256, src] of resolved) images.set(sha256, src);
            }
          }
          const resolveImage: DocumentPdfImageResolver = (image) => {
            const src = images.get(image.sha256);
            return src === undefined ? { kind: "unavailable" } : { kind: "authorized", src };
          };
          if (format === "pdf") {
            if (options.documentPdf === undefined) return refusal("unavailable", "pdf_print_service_unavailable");
            const rendered = await options.documentPdf({
              text: source.value.text,
              title,
              docV2: doc,
              resolveImage,
            });
            if (!rendered.ok)
              return refusal(rendered.error, rendered.reason, rendered.detail === undefined ? {} : rendered.detail);
            bytes = rendered.pdf;
          } else if (format === "markdown") {
            bytes = new TextEncoder().encode(renderDocV2Markdown(doc));
          } else if (format === "text") {
            bytes = new TextEncoder().encode(renderDocV2PlainText(doc, { tabId: tabId ?? "main" }));
          } else if (format === "docx") {
            bytes = await renderDocV2Docx(doc, { tabId: tabId ?? "main" });
          } else {
            const rendered = renderDocV2ExportHtml(doc, { title, tabId: tabId ?? "main", resolveImage });
            if (!rendered.ok) return refusal("validation", rendered.reason, { artifactId });
            bytes = new TextEncoder().encode(rendered.html);
          }
        } else {
          let text = source.value.text;
          if (selection !== undefined) {
            const selected = selectMarkdownText(text, selection);
            if (selected === null) return refusal("validation", "selection_invalid", { artifactId });
            text = selected;
          }
          if (format === "pdf") {
            if (options.documentPdf === undefined) return refusal("unavailable", "pdf_print_service_unavailable");
            const rendered = await options.documentPdf({ text, title });
            if (!rendered.ok)
              return refusal(rendered.error, rendered.reason, rendered.detail === undefined ? {} : rendered.detail);
            bytes = rendered.pdf;
          } else {
            bytes = await renderDocumentExport({ text, format, title });
          }
        }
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
        description: `List the tabs one markdown document holds, ordered by position: each tab's tabId, name, position, publishedSeq and currentRevisionId. Requires ${readScope}. Rules: howto topic "documents".`,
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
        description: `Create one tab on a markdown document: returns it with an empty draft, sequence 0 and no published revision; tabId names it for other document tools and position orders it. Requires ${scope}. Rules: howto topic "documents".`,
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
        description: `Rename one tab of a markdown document, the main tab included, and answer the tab with its new name. Only the name changes: the tab keeps its id, position, draft sequence and published revision. Requires ${scope}. Rules: howto topic "documents".`,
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
        description: `Set the order of every tab of a markdown document and answer them in that order: tabIds must name every tab the document holds exactly once. Returns the tabs in their new order. Requires ${scope}. Rules: howto topic "documents".`,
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
        description: `Delete one tab of a markdown document together with its draft, pending operations and tab-scoped revisions. Returns the artifactId and the deleted tab. Requires ${scope}. Rules: howto topic "documents".`,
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

    const sceneRefusalOf = (
      body: SceneRefusalBody,
      context?: { tool: string; request: RecoveryRequest },
    ): ToolReply => {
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
        description: `Return the frame index of one canvas draft: one entry per frame with id, name, node count, bbox and delivery mark, plus pages, guides, version, loose node count and handoff. Requires ${readScope}. Rules: howto topic "scenes".`,
        inputSchema: sceneOutlineInput.shape,
      },
      async ({ artifactId }) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        const outcome = await sceneOutlineOf(backend, { artifactId, ownerId: access.userId });
        if (!outcome.ok) return sceneRefusalOf(outcome.refusal);
        return replyWith(objectRecord(outcome.value), {
          external: ["frames[].name", "pages[].name", "delivery.notes"],
        });
      },
    );
    server.registerTool(
      "artifact_get_scene",
      {
        title: "Render a canvas or deck for the host viewer",
        annotations: { readOnlyHint: true },
        description: `Render one canvas or deck's current draft as a complete HTML document, the same the viewer serves: a canvas as one surface with frames and a fit control, a deck as one slide at a time. Requires ${readScope}. Rules: howto topic "scenes".`,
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
        description: `Read one Design's design system: colour, font-size and spacing tokens, the CSS variables the sealed bridge declares, and each component's locators, styles and applying artboards. Requires ${readScope}. Rules: howto topic "design-system".`,
        inputSchema: sceneSystemInput.shape,
      },
      async ({ artifactId }) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        const outcome = await sceneSystemOf(backend, { artifactId, ownerId: access.userId });
        if (!outcome.ok) return sceneRefusalOf(outcome.refusal);
        return replyWith(objectRecord(outcome.value), {
          external: ["tokens[].name", "components[].name", "components[].entries[]"],
        });
      },
    );
    server.registerTool(
      "scene_read",
      {
        title: "Read one canvas frame or the canvas level",
        annotations: { readOnlyHint: true },
        description: `Read one frame of a canvas draft — its geometry, nodes and delivery mark — or, without frameId, its loose canvas-level nodes; nodeIds narrows either and includeElements answers an inline artboard's element tree. Requires ${readScope}. Rules: howto topic "scenes".`,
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
        return replyWith(objectRecord(outcome.value), {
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
        description: `Apply one atomic canvas batch under baseSeq and idempotencyKey: frames, nodes, pages, edit_artboard, delivery, design system and replace_scene. Returns seq, boxes, violations, changed frames and publish state. With generation { sessionId, nextIntent?, close? }: only add_frame on a pending reservation; reply adds stored and generation. Requires ${scope}. Rules: howto topic "scenes".`,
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
          frames: z.array(z.object({ id: z.string(), htmlSha256: z.string().regex(HEX_SHA256) })).optional(),
          notices: z.array(z.object({ code: z.string(), ids: z.array(z.string()).optional() })).optional(),
          stored: z.boolean().optional(),
          generation: generationBatchOutputSchema.optional(),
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
            ...(input.generation === undefined ? {} : { generation: input.generation }),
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
      const row = await commentDocument(query, userId, artifactId, "owner", lock);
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
      tabId: string | null,
      revisionId: string | null,
      body: string,
    ): Promise<ToolReply> => {
      const inserted = await insertComment(client, {
        artifactId,
        authorId: userId,
        parentId,
        anchor,
        tabId,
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
        description: `List an owned document's roots with ordered replies, anchors, bodies and resolution timestamps; optional tabId narrows to one tab. Authors come back as { id, name, image }. Requires ${readScope}. Rules: howto topic "comments".`,
        inputSchema: { artifactId: artifactIdSchema, tabId: tabIdSchema },
      },
      async ({ artifactId, tabId }) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        const gate = await commentGate(undefined, access.userId, artifactId);
        if ("content" in gate) return gate;
        const markdown = rendersInlineMarkdown(gate.kind);
        if (tabId !== undefined && !markdown)
          return refusal("unknown_tab", "document_has_no_tabs", { artifactId, kind: gate.kind });
        const allRows = await listComments(undefined, artifactId, false);
        const rows = tabId === undefined ? allRows : commentsOnTab(allRows, tabId);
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
        const redact = (anchor: unknown): AnyCommentAnchor | null => {
          if (!isArtboardAnchor(anchor))
            return typeof anchor === "object" && anchor !== null ? (anchor as AnyCommentAnchor) : null;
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
                tabId: markdown ? commentTabOf(row) : null,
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
      "artifact_list_notifications",
      {
        title: "List internal notifications",
        annotations: { readOnlyHint: true },
        description: `List the caller's notifications grouped by intervention with readable artifact titles. Requires ${readScope}. Rules: howto topic "comments".`,
        inputSchema: { limit: z.number().int().min(1).max(200).optional() },
      },
      async ({ limit }) => {
        const access = allow(readScope);
        if (!access.ok) return access.reply;
        if (listNotifications === undefined) return refusal("unavailable", "notifications_backend_unavailable");
        const listed = await listNotifications({
          userId: access.userId,
          ...(limit === undefined ? {} : { limit }),
        });
        return replyWith(listed as unknown as Record<string, unknown>, {
          external: ["groups[].artifactTitle", "groups[].events[].actorName"],
        });
      },
    );
    server.registerTool(
      "artifact_add_comment",
      {
        title: "Comment on a document anchor",
        description: `Comment on a visible document by anchor: markdown text-range, block or doc-v2 (validated against the current Docs v2 draft), html element or page-point, canvas board-point, artboard-point or interior-point, deck slide-point or artboard-point; tabId defaults to main. Returns the root. Requires ${scope}. Rules: howto topic "comments".`,
        inputSchema: {
          artifactId: artifactIdSchema,
          anchor: commentAnchorSchema,
          body: z.string(),
          tabId: tabIdSchema,
        },
      },
      async ({ artifactId, anchor, body, tabId }) => {
        const access = allow(scope);
        if (!access.ok) return access.reply;
        if (anchor.kind === "doc-v2") {
          if (!UUID_RE.test(artifactId))
            return refusal("invalid_artifact_id", "artifactId must be a canonical lowercase uuid (8-4-4-4-12 hex)");
          const addDocV2 = backend.docV2CommentAdd;
          if (addDocV2 === undefined) return refusal("unavailable", "doc_v2_backend_unavailable", { artifactId });
          const rejected = bodyError(body);
          if (rejected) return rejected;
          const added = await addDocV2({
            artifactId,
            userId: access.userId,
            body,
            anchor,
            ...(tabId === undefined ? {} : { tabId }),
            surface: "mcp",
            scopes: claims.scopes,
          });
          if (!added.ok) {
            const detail: Record<string, unknown> = { artifactId };
            if (added.kind === "too_large") detail.maxCharacters = MAX_COMMENT_QUOTE;
            if (added.formatVersion !== undefined) detail.formatVersion = added.formatVersion;
            if (added.expectedFormatVersion !== undefined) detail.expectedFormatVersion = added.expectedFormatVersion;
            if (added.actualFormatVersion !== undefined) detail.actualFormatVersion = added.actualFormatVersion;
            if (added.tabId !== undefined) detail.tabId = added.tabId;
            return refusal(added.kind, added.reason, detail);
          }
          return reply({ id: added.value.id });
        }
        const preGate = await commentGate(undefined, access.userId, artifactId);
        if ("content" in preGate) return preGate;
        const doc = preGate;
        const rejected = bodyError(body);
        if (rejected) return rejected;
        if (!anchorKindAllowed(doc.kind, anchor.kind))
          return refusal("unsupported_anchor_kind", "unsupported_anchor_kind", {
            acceptedKinds: anchorKindsForDocument(doc.kind),
          });
        const tab = storedCommentTab(tabId);
        if (tabId !== undefined && !rendersInlineMarkdown(doc.kind))
          return refusal("unknown_tab", "document_has_no_tabs", { artifactId, kind: doc.kind });
        let onTab: McpDocumentState | null = null;
        if (tab !== null) {
          const opened = await openDocument(access.userId, artifactId, tabId);
          if ("content" in opened) return opened;
          onTab = opened;
        }
        type PreparedAnchor =
          | { kind: "block"; anchor: BlockAnchor; refusal: ToolReply; aligned: null }
          | {
              kind: "block";
              anchor: BlockAnchor;
              refusal: null;
              aligned: Extract<Awaited<ReturnType<typeof alignedBlocks>>, { pairs: unknown }>;
            }
          | { kind: "text-range"; anchor: TextRangeAnchor; source: string | ToolReply | null }
          | { kind: "scene"; anchor: SceneAnchor; loaded: Awaited<ReturnType<typeof loadScene>> }
          | { kind: "artboard"; anchor: ArtboardPointAnchor; loaded: Awaited<ReturnType<typeof loadScene>> }
          | { kind: "plain" };
        const prepareAnchor = async (
          preRevision: { id: string; storageKey: string; sha256: string; formatVersion?: number | null } | null,
        ): Promise<PreparedAnchor> => {
          if (anchor.kind === "block") {
            const opened = onTab ?? (await openDocument(access.userId, artifactId));
            if ("content" in opened) return { kind: "block", anchor, refusal: opened, aligned: null };
            const aligned = await alignedBlocks(access.userId, artifactId, opened.text, tabId);
            if ("content" in aligned) return { kind: "block", anchor, refusal: aligned, aligned: null };
            return { kind: "block", anchor, refusal: null, aligned };
          }
          if (anchor.kind === "text-range") {
            if (onTab !== null) return { kind: "text-range", anchor, source: onTab.text };
            if (preRevision === null) return { kind: "text-range", anchor, source: null };
            const revisionVersion = parseDocumentFormatVersion(preRevision.formatVersion ?? 1);
            if (!revisionVersion.ok)
              return {
                kind: "text-range",
                anchor,
                source: refusal("validation", "unsupported_document_version", {
                  artifactId,
                  ...(revisionVersion.error.formatVersion === undefined
                    ? {}
                    : { formatVersion: revisionVersion.error.formatVersion }),
                }),
              };
            if (revisionVersion.value !== 1)
              return {
                kind: "text-range",
                anchor,
                source: refusal("validation", "version_mismatch", {
                  artifactId,
                  expectedFormatVersion: 1,
                  actualFormatVersion: revisionVersion.value,
                }),
              };
            const read = await getRevisionBytes({
              storageKey: preRevision.storageKey,
              maxBytes: MAX_ARTIFACT_BYTES,
            });
            if (!read.ok) return { kind: "text-range", anchor, source: refusalOf(read) };
            const decoded = decodeMarkdownText(read.value.bytes);
            return {
              kind: "text-range",
              anchor,
              source: decoded.ok
                ? decoded.text
                : refusal("not_valid_utf8_markdown", "stored markdown bytes are not valid UTF-8"),
            };
          }
          if (isSceneAnchor(anchor))
            return { kind: "scene", anchor, loaded: await loadScene(backend, access.userId, artifactId) };
          if (isArtboardAnchor(anchor))
            return { kind: "artboard", anchor, loaded: await loadScene(backend, access.userId, artifactId) };
          return { kind: "plain" };
        };
        for (let attempt = 0; ; attempt += 1) {
          const preRevision = (await currentRevision(undefined, artifactId, true)) ?? null;
          const prepared = await prepareAnchor(preRevision);
          let retry = false;
          const reply = await mutateComment(access.userId, artifactId, async (client) => {
            const revision = (await currentRevision(client, artifactId, true)) ?? null;
            if (!revision) return refusal("not_found", "revision_not_found");
            const retryConflict = (): ToolReply => {
              if (attempt >= 2)
                return refusal("concurrent_edit", "revision_changed_while_loading_anchor", {
                  artifactId,
                  currentRevisionId: revision.id,
                });
              retry = true;
              return refusal("concurrent_edit", "revision_changed_while_loading_anchor", { artifactId });
            };
            if (
              (anchor.kind === "text-range" || prepared.kind === "artboard") &&
              onTab === null &&
              (preRevision === null || preRevision.id !== revision.id)
            )
              return retryConflict();
            if (prepared.kind === "text-range") {
              if (prepared.source === null) return retryConflict();
              if (typeof prepared.source !== "string") return prepared.source;
              if (Array.from(prepared.anchor.quotedText).length > MAX_COMMENT_QUOTE)
                return refusal("too_large", "comment_quote_exceeds_cap", { maxCharacters: MAX_COMMENT_QUOTE });
              const selected = anchorText(prepared.source, prepared.anchor);
              if (selected === null) return refusal("validation", "invalid_anchor");
              if (selected !== prepared.anchor.quotedText) return refusal("anchor_mismatch", "anchor_mismatch");
            }
            if (prepared.kind === "block") {
              if (prepared.refusal !== null) return prepared.refusal;
              const named = prepared.aligned.pairs.find((entry) => entry.row.blockId === prepared.anchor.blockId);
              if (named === undefined || !blockAnchorIsCurrent(named.block.content, prepared.anchor))
                return refusal("unknown_block", "anchor_block_is_not_live", {
                  artifactId,
                  blockId: prepared.anchor.blockId,
                });
            }
            if (prepared.kind === "scene") {
              if (!prepared.loaded.ok) return sceneRefusalOf(prepared.loaded.refusal);
              if (sceneAnchorRefusal(prepared.loaded.value.scene, prepared.anchor) !== null)
                return refusal("unknown_node", "anchor_node_is_not_in_the_scene", {
                  artifactId,
                  nodeId: prepared.anchor.nodeId,
                });
            }
            if (prepared.kind === "artboard") {
              if (!prepared.loaded.ok) return sceneRefusalOf(prepared.loaded.refusal);
              const identity = sceneArtboardIdentitiesOf(prepared.loaded.value.scene)[prepared.anchor.boardId];
              if (!prepared.loaded.value.scene.frames.some((candidate) => candidate.id === prepared.anchor.boardId))
                return refusal("unknown_frame", "anchor_frame_is_not_in_the_scene", {
                  artifactId,
                  boardId: prepared.anchor.boardId,
                });
              if (identity === undefined)
                return refusal("unknown_source", "anchor_frame_has_no_artboard", {
                  artifactId,
                  boardId: prepared.anchor.boardId,
                });
              const anchorRefusal = artboardAnchorRefusalOf(identity, prepared.anchor);
              if (anchorRefusal !== null)
                return refusal(
                  anchorRefusal,
                  anchorRefusal === "revision_mismatch"
                    ? "anchor_revision_is_not_the_pinned_source"
                    : "anchor_names_no_artboard_content",
                  {
                    artifactId,
                    boardId: prepared.anchor.boardId,
                    ...(prepared.anchor.revisionId === undefined ? {} : { revisionId: prepared.anchor.revisionId }),
                  },
                );
              const sourceId = pinnedArtboardAnchorSourceOf(identity, prepared.anchor);
              if (sourceId !== null) {
                const sourceDocument = await backend.commentDocument(client, access.userId, sourceId, "shared");
                if (!artboardSourceIsReadable(sourceDocument))
                  return refusal("source_unavailable", "source_is_not_readable", {
                    artifactId,
                    sourceArtifactId: sourceId,
                  });
              }
            }
            return insertStored(client, artifactId, access.userId, null, anchor, tab, revision.id, body);
          });
          if (retry) continue;
          return reply;
        }
      },
    );
    server.registerTool(
      "artifact_reply_comment",
      {
        title: "Reply to a comment thread",
        description: `Reply to an owned document's root comment with body only, nonblank and at most ${MAX_COMMENT_BODY} characters. Returns the reply. Requires ${scope}. Rules: howto topic "comments".`,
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
          return insertStored(client, artifactId, access.userId, parent.id, null, null, null, body);
        });
      },
    );
    for (const operation of ["resolve", "unresolve"] as const) {
      server.registerTool(
        `artifact_${operation}_comment`,
        {
          title: `${operation === "resolve" ? "Resolve" : "Unresolve"} a markdown comment thread`,
          description: `Set or clear resolvedAt on an owned markdown document's root comment: resolve marks the thread resolved and unresolve reopens it. Returns the comment id. Requires ${scope}. Rules: howto topic "comments".`,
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
  redact: (anchor: unknown) => AnyCommentAnchor | null = (anchor) =>
    typeof anchor === "object" && anchor !== null ? (anchor as AnyCommentAnchor) : null,
) => {
  const anchor = redact(row.anchor ?? inheritedAnchor ?? null);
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
