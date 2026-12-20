import { Unauthorized } from "@artiflow/sdk/auth";
import {
  artifactDetailSchema,
  v1ArtifactBytesResponseSchema,
  v1ArtifactUpdateResponseSchema,
  type ArtifactDetail,
  type ArtifactMetadata,
  type CreateArtifactResponse,
  type V1ArtifactBytesResponse,
} from "@artiflow/contracts/artifacts";
import {
  documentResponseSchema,
  savedRevisionSchema,
  type DocumentResponse,
  type SavedRevision,
} from "@artiflow/contracts/document";
import {
  commentListResponseSchema,
  commentMutationResponseSchema,
  type CommentAnchorWire,
  type CommentListResponse,
  type CommentMutationResponse,
} from "@artiflow/contracts/comments";
import { acceptsTextOperations, capabilitiesFor } from "@artiflow/domain/kinds";
import { applyLineOps, joinLines, toLines, type LineOp } from "@artiflow/domain/markdown";
import type { DocumentOperation } from "@artiflow/domain/document-operations";
import type { SceneOperation } from "@artiflow/domain/scene-operations";

export type Refusal = { error: string; message: string; [key: string]: unknown };

export class ArtifactRefusal extends Error {
  readonly body: Refusal;
  constructor(body: Refusal) {
    super(body.message);
    this.name = "ArtifactRefusal";
    this.body = body;
  }
}

type Schema<T> = { safeParse: (value: unknown) => { success: true; data: T } | { success: false } };

export type ArtifactApiOptions = {
  base: string;
  token: string;
  request?: typeof fetch;
  signal?: AbortSignal;
};

export type WriteInput = {
  text: string;
  kind?: string;
  title?: string;
  artifactId?: string;
  expectedRevisionId?: string;
};

export type MarkdownInput = { artifactId: string; from?: number; to?: number };

export type EditLinesInput = { artifactId: string; expectedRevisionId: string; ops: LineOp[] };

export type SceneOutlineInput = { artifactId: string };

export type SceneReadInput = {
  artifactId: string;
  frameId?: string;
  nodeIds?: string[];
  includeHtml?: boolean;
  includeElements?: boolean;
  elementId?: string;
};

export type GenerationPlacement = { pageId?: string; x: number; y: number; w: number; h: number };

export type GenerationOutlineEntry = {
  label: string;
  placement?: GenerationPlacement;
  type?: string;
  level?: number;
};

export type GenerationStartInput = {
  title: string;
  kind?: "markdown" | "canvas";
  outline?: GenerationOutlineEntry[];
  idempotencyKey: string;
};

export type GenerationIntent = { label: string; reservationId?: string } | null;

export type GenerationBlock = { sessionId: string; nextIntent?: GenerationIntent; close?: boolean };

export type GenerationMutation =
  | { kind: "activity"; activity: "working" | "idle" }
  | { kind: "intent"; intent: GenerationIntent }
  | { kind: "append"; reservations: GenerationOutlineEntry[] }
  | { kind: "withdraw"; reservationIds: string[] }
  | { kind: "cancel" }
  | { kind: "fail" }
  | { kind: "complete" }
  | { kind: "resume" };

export type GenerationGetInput = { artifactId: string; tabId?: string };

export type GenerationUpdateInput = {
  artifactId: string;
  tabId?: string;
  sessionId?: string;
  idempotencyKey: string;
  expectedProgressSeq?: number;
  mutation: GenerationMutation;
};

export type DocumentApplyInput = {
  artifactId: string;
  tabId?: string;
  baseSeq: number;
  idempotencyKey: string;
  ops: DocumentOperation[];
  generation?: GenerationBlock;
};

export type DocV2ReadInput = {
  artifactId: string;
  tabId?: string;
  mode?: "outline" | "nodes" | "markdown";
  section?: string;
  nodeIds?: string[];
  range?: { start: number; end: number };
  offset?: number;
  limit?: number;
  includeGuards?: boolean;
  includeAttrs?: boolean;
};

export type DocV2ApplyInput = {
  artifactId: string;
  tabId?: string;
  baseSeq: number;
  idempotencyKey: string;
  ops: Record<string, unknown>[];
  generation?: GenerationBlock;
};

export type SceneApplyInput = {
  artifactId: string;
  baseSeq: number;
  idempotencyKey: string;
  ops: SceneOperation[];
  generation?: GenerationBlock;
};

export type SceneSystemInput = { artifactId: string };

export type AddCommentInput = { artifactId: string; anchor: CommentAnchorWire; body: string };

export type ReplyCommentInput = { artifactId: string; commentId: string; body: string };

export type CommentReferenceInput = { artifactId: string; commentId: string };

export type ResolveLinkInput = { link: string };

export type ArtifactApi = ReturnType<typeof createArtifactApi>;

const messages: Record<string, string> = {
  concurrent_edit: "document_changed_since_read",
  concurrent_commit: "artifact_changed_since_read",
  not_found: "artifact_not_visible_to_owner",
  gone: "artifact_deleted",
  wrong_kind: "artifact_kind_mismatch",
  expected_revision_id_required: "expectedRevisionId is required to update an existing artifact",
  artifact_id_required_for_expected_revision: "artifactId is required with expectedRevisionId",
  no_current_revision: "artifact_has_no_current_revision",
  text_required: "text_required",
  too_large: "the document exceeds the artifact size cap",
  unauthorized: "the credential may not use this route",
  forbidden: "the credential may not write this artifact",
  artifact_unavailable: "artifact bytes are unavailable",
  invalid_request: "invalid_request",
  empty_line_window: "empty_line_window",
  validation: "invalid_line_operation",
  unreadable_response: "the instance answered a body this plugin cannot read",
  http: "the instance answered with an unexpected status",
  insufficient_scope: "the connection has not authorized a scope this tool needs",
  revision_conflict: "document_changed_since_read",
  anchor_mismatch: "anchor_quote_no_longer_matches_the_source",
  invalid_anchor: "invalid_anchor",
  body_required: "body_required",
  root_requires_anchor: "a_root_comment_needs_an_anchor",
  reply_has_no_anchor: "a_reply_carries_no_anchor",
  nested_reply: "reply_target_is_not_a_root",
  root_required: "reply_is_not_root",
  comment_not_found: "comment_not_found",
  unsupported_anchor_kind: "unsupported_anchor_kind_for_this_artifact",
  unknown_node: "anchor_node_is_not_in_the_scene",
  unknown_frame: "anchor_frame_is_not_in_the_scene",
  unknown_source: "anchor_source_is_unknown",
  source_unavailable: "anchor_source_is_not_readable",
  invalid_link: "invalid_link",
  unreadable_scene: "the_stored_scene_cannot_be_read",
  generation_session_required: "generation_session_required",
  generation_session_id_mismatch: "generation_session_id_mismatch",
  generation_kind_mismatch: "generation_kind_mismatch",
  generation_not_active: "generation_not_active",
  version_mismatch: "this tool expects another document format version",
  unsupported_document_version: "the stored document declares an unknown format version",
  doc_invalid: "the Docs v2 tree failed validation",
  doc_v2_write_transport_required:
    "Docs v2 writes need an authorized transport and are not enabled on this instance yet",
};

const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};

export function createArtifactApi(options: ArtifactApiOptions) {
  const request = options.request ?? fetch;
  const base = options.base.replace(/\/$/, "");

  const refusal = (error: string, extra: Record<string, unknown> = {}): never => {
    throw new ArtifactRefusal({ error, message: messages[error] ?? error, ...extra });
  };

  const send = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${options.token}`);
    headers.set("accept", "application/json");
    if (init.body !== undefined) headers.set("content-type", "application/json");
    const response = await request(`${base}/api/v1${path}`, {
      ...init,
      method: init.method ?? "GET",
      headers,
      cache: "no-store",
      signal: options.signal,
    });
    const text = await response.text();
    let payload: unknown = null;
    try {
      payload = text.trim() === "" ? null : JSON.parse(text);
    } catch {
      payload = null;
    }
    if (response.status === 401) throw new Unauthorized("Artiflow API rejected the access token");
    return { status: response.status, ok: response.ok, payload };
  };

  const failure = (payload: unknown, status: number): never => {
    const body = object(payload);
    const error = typeof body.error === "string" ? body.error : "http";
    const extra = Object.fromEntries(Object.entries(body).filter(([key]) => key !== "error"));
    return refusal(error, { ...extra, ...(error === "http" ? { status } : {}) });
  };

  const parse = <T>(schema: Schema<T>, payload: unknown, extra: Record<string, unknown>): T => {
    const parsed = schema.safeParse(payload);
    return parsed.success ? parsed.data : refusal("unreadable_response", extra);
  };

  const read = async <T>(schema: Schema<T>, path: string, extra: Record<string, unknown>): Promise<T> => {
    const response = await send(path);
    if (!response.ok) return failure(response.payload, response.status);
    return parse(schema, response.payload, extra);
  };

  const document = (artifactId: string) =>
    read<DocumentResponse>(documentResponseSchema, `/artifacts/${encodeURIComponent(artifactId)}/document`, {
      artifactId,
    });

  const currentRevision = async (artifactId: string): Promise<Record<string, string>> => {
    const live = await send(`/artifacts/${encodeURIComponent(artifactId)}/document`);
    const revisionId = object(live.payload).revisionId;
    return live.ok && typeof revisionId === "string" ? { currentRevisionId: revisionId } : {};
  };

  const currentRevisionOf = async (artifactId: string): Promise<Record<string, string>> => {
    const live = await send(`/artifacts/${encodeURIComponent(artifactId)}`);
    const revision = object(object(live.payload).revision);
    return live.ok && typeof revision.id === "string" ? { currentRevisionId: revision.id } : {};
  };

  const objectReply = (response: { ok: boolean; status: number; payload: unknown }): Record<string, unknown> => {
    if (!response.ok) return failure(response.payload, response.status);
    return object(response.payload);
  };

  const kindOf = async (artifactId: string): Promise<string> => {
    const detail = await read<ArtifactDetail>(artifactDetailSchema, `/artifacts/${encodeURIComponent(artifactId)}`, {
      artifactId,
    });
    if (detail.kind === "unknown") return refusal("wrong_kind", { artifactId });
    return detail.kind;
  };

  return {
    async probe(): Promise<void> {
      const response = await send("/artifacts");
      if (!response.ok) failure(response.payload, response.status);
    },

    async metadata(input: { artifactId: string }): Promise<ArtifactMetadata> {
      const detail = await read<ArtifactDetail>(
        artifactDetailSchema,
        `/artifacts/${encodeURIComponent(input.artifactId)}`,
        {
          artifactId: input.artifactId,
        },
      );
      const { revision } = detail;
      if (revision === null) return refusal("no_current_revision", { artifactId: input.artifactId });
      if (detail.kind === "unknown") return refusal("wrong_kind", { artifactId: input.artifactId });
      return {
        artifactId: detail.id,
        revisionId: revision.id,
        revisionNumber: revision.revisionNumber,
        kind: detail.kind,
        sha256: revision.sha256,
        sizeBytes: revision.sizeBytes,
      };
    },

    async get(input: { artifactId: string; revisionId?: string }): Promise<V1ArtifactBytesResponse> {
      const query = input.revisionId === undefined ? "" : `?revisionId=${encodeURIComponent(input.revisionId)}`;
      return read<V1ArtifactBytesResponse>(
        v1ArtifactBytesResponseSchema,
        `/artifacts/${encodeURIComponent(input.artifactId)}/bytes${query}`,
        { artifactId: input.artifactId },
      );
    },

    async getMarkdown(input: MarkdownInput) {
      const doc = await document(input.artifactId);
      const lines = toLines(doc.text);
      const from = Math.max(1, input.from ?? 1);
      const to = Math.min(lines.length, input.to ?? lines.length);
      if (from > to) return refusal("empty_line_window", { lineCount: lines.length, from, to });
      return {
        artifactId: input.artifactId,
        revisionId: doc.revisionId,
        lineCount: lines.length,
        from,
        to,
        lines: lines.slice(from - 1, to),
      };
    },

    async editLines(input: EditLinesInput) {
      const doc = await document(input.artifactId);
      if (doc.revisionId !== input.expectedRevisionId)
        return refusal("concurrent_edit", { artifactId: input.artifactId, currentRevisionId: doc.revisionId });
      const applied = applyLineOps(toLines(doc.text), input.ops);
      if (!applied.ok) {
        if (applied.kind === "expectation_mismatch")
          return refusal("expectation_mismatch", {
            reason: applied.reason,
            opIndex: applied.opIndex,
            window: applied.window,
          });
        return refusal("validation", {
          reason: applied.kind === "empty_ops" ? "ops_required" : applied.reason,
          opIndex: "opIndex" in applied ? applied.opIndex : undefined,
        });
      }
      const text = joinLines(applied.value);
      if (text.length === 0) return refusal("validation", { reason: "bytes_required" });
      const response = await send(`/artifacts/${encodeURIComponent(input.artifactId)}/document`, {
        method: "PUT",
        body: JSON.stringify({ text, expectedRevisionId: input.expectedRevisionId }),
      });
      if (!response.ok) {
        if (object(response.payload).error === "concurrent_edit")
          return refusal("concurrent_edit", {
            artifactId: input.artifactId,
            ...(await currentRevision(input.artifactId)),
          });
        return failure(response.payload, response.status);
      }
      const saved = parse<SavedRevision>(savedRevisionSchema, response.payload, { artifactId: input.artifactId });
      return {
        artifactId: input.artifactId,
        revisionId: saved.revisionId,
        revisionNumber: saved.revisionNumber,
        lineCount: applied.value.length,
        appliedOps: input.ops.length,
        sha256: saved.sha256,
      };
    },

    async listComments(input: { artifactId: string }): Promise<{ comments: CommentListResponse["comments"] }> {
      const listed = await read<CommentListResponse>(
        commentListResponseSchema,
        `/artifacts/${encodeURIComponent(input.artifactId)}/comments`,
        { artifactId: input.artifactId },
      );
      return { comments: listed.comments };
    },

    async generationStart(input: GenerationStartInput): Promise<Record<string, unknown>> {
      const body = {
        title: input.title,
        ...(input.kind === undefined ? {} : { kind: input.kind }),
        ...(input.outline === undefined ? {} : { outline: input.outline }),
        idempotencyKey: input.idempotencyKey,
      };
      return objectReply(await send("/artifacts/generation", { method: "POST", body: JSON.stringify(body) }));
    },

    async generationGet(input: GenerationGetInput): Promise<Record<string, unknown>> {
      const query = input.tabId === undefined ? "" : `?tab=${encodeURIComponent(input.tabId)}`;
      return objectReply(await send(`/artifacts/${encodeURIComponent(input.artifactId)}/generation${query}`));
    },

    async generationUpdate(input: GenerationUpdateInput): Promise<Record<string, unknown>> {
      const body = {
        ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
        ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
        idempotencyKey: input.idempotencyKey,
        ...(input.expectedProgressSeq === undefined ? {} : { expectedProgressSeq: input.expectedProgressSeq }),
        mutation: input.mutation,
      };
      return objectReply(
        await send(`/artifacts/${encodeURIComponent(input.artifactId)}/generation/update`, {
          method: "POST",
          body: JSON.stringify(body),
        }),
      );
    },

    async documentApply(input: DocumentApplyInput): Promise<Record<string, unknown>> {
      const body = {
        ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
        baseSeq: input.baseSeq,
        idempotencyKey: input.idempotencyKey,
        ops: input.ops,
        ...(input.generation === undefined ? {} : { generation: input.generation }),
      };
      return objectReply(
        await send(`/artifacts/${encodeURIComponent(input.artifactId)}/document/apply`, {
          method: "POST",
          body: JSON.stringify(body),
        }),
      );
    },

    async docV2Read(input: DocV2ReadInput): Promise<Record<string, unknown>> {
      const params = new URLSearchParams();
      if (input.tabId !== undefined) params.set("tabId", input.tabId);
      if (input.mode !== undefined) params.set("mode", input.mode);
      if (input.section !== undefined) params.set("section", input.section);
      if (input.nodeIds !== undefined) params.set("nodeIds", input.nodeIds.join(","));
      if (input.range !== undefined) {
        params.set("rangeStart", String(input.range.start));
        params.set("rangeEnd", String(input.range.end));
      }
      if (input.offset !== undefined) params.set("offset", String(input.offset));
      if (input.limit !== undefined) params.set("limit", String(input.limit));
      if (input.includeGuards !== undefined) params.set("includeGuards", String(input.includeGuards));
      if (input.includeAttrs !== undefined) params.set("includeAttrs", String(input.includeAttrs));
      const query = params.size === 0 ? "" : `?${params.toString()}`;
      return objectReply(await send(`/artifacts/${encodeURIComponent(input.artifactId)}/doc-v2/read${query}`));
    },

    async docV2Apply(input: DocV2ApplyInput): Promise<Record<string, unknown>> {
      const body = {
        ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
        baseSeq: input.baseSeq,
        idempotencyKey: input.idempotencyKey,
        ops: input.ops,
        ...(input.generation === undefined ? {} : { generation: input.generation }),
      };
      return objectReply(
        await send(`/artifacts/${encodeURIComponent(input.artifactId)}/doc-v2/apply`, {
          method: "POST",
          body: JSON.stringify(body),
        }),
      );
    },

    async sceneOutline(input: SceneOutlineInput): Promise<Record<string, unknown>> {
      return objectReply(await send(`/artifacts/${encodeURIComponent(input.artifactId)}/scene/outline`));
    },

    async sceneRead(input: SceneReadInput): Promise<Record<string, unknown>> {
      const query = [
        input.frameId === undefined || input.frameId === "" ? "" : `frameId=${encodeURIComponent(input.frameId)}`,
        input.nodeIds === undefined || input.nodeIds.length === 0
          ? ""
          : `nodeIds=${input.nodeIds.map((id) => encodeURIComponent(id)).join(",")}`,
        input.includeHtml === true ? "includeHtml=true" : "",
        input.includeElements === true ? "includeElements=true" : "",
        input.elementId === undefined || input.elementId === ""
          ? ""
          : `elementId=${encodeURIComponent(input.elementId)}`,
      ].filter((part) => part.length > 0);
      const suffix = query.length === 0 ? "" : `?${query.join("&")}`;
      return objectReply(await send(`/artifacts/${encodeURIComponent(input.artifactId)}/scene/read${suffix}`));
    },

    async sceneApply(input: SceneApplyInput): Promise<Record<string, unknown>> {
      const body = {
        baseSeq: input.baseSeq,
        idempotencyKey: input.idempotencyKey,
        ops: input.ops,
        ...(input.generation === undefined ? {} : { generation: input.generation }),
      };
      return objectReply(
        await send(`/artifacts/${encodeURIComponent(input.artifactId)}/scene/apply`, {
          method: "POST",
          body: JSON.stringify(body),
        }),
      );
    },

    async sceneSystem(input: SceneSystemInput): Promise<Record<string, unknown>> {
      return objectReply(await send(`/artifacts/${encodeURIComponent(input.artifactId)}/scene/system`));
    },

    async addComment(input: AddCommentInput): Promise<CommentMutationResponse> {
      const live = await currentRevisionOf(input.artifactId);
      if (live.currentRevisionId === undefined) return refusal("no_current_revision", { artifactId: input.artifactId });
      const response = await send(`/artifacts/${encodeURIComponent(input.artifactId)}/comments`, {
        method: "POST",
        body: JSON.stringify({ anchor: input.anchor, body: input.body, expectedRevisionId: live.currentRevisionId }),
      });
      if (!response.ok) {
        if (object(response.payload).error === "revision_conflict")
          return refusal("revision_conflict", {
            artifactId: input.artifactId,
            ...(await currentRevisionOf(input.artifactId)),
          });
        return failure(response.payload, response.status);
      }
      return parse<CommentMutationResponse>(commentMutationResponseSchema, response.payload, {
        artifactId: input.artifactId,
      });
    },

    async replyComment(input: ReplyCommentInput): Promise<CommentMutationResponse> {
      const response = await send(`/artifacts/${encodeURIComponent(input.artifactId)}/comments`, {
        method: "POST",
        body: JSON.stringify({ parentId: input.commentId, body: input.body }),
      });
      if (!response.ok) return failure(response.payload, response.status);
      return parse<CommentMutationResponse>(commentMutationResponseSchema, response.payload, {
        artifactId: input.artifactId,
      });
    },

    async setCommentResolved(input: CommentReferenceInput & { resolved: boolean }): Promise<CommentMutationResponse> {
      const action = input.resolved ? "resolve" : "unresolve";
      const response = await send(
        `/artifacts/${encodeURIComponent(input.artifactId)}/comments/${encodeURIComponent(input.commentId)}/${action}`,
        { method: "POST" },
      );
      if (!response.ok) return failure(response.payload, response.status);
      return parse<CommentMutationResponse>(commentMutationResponseSchema, response.payload, {
        artifactId: input.artifactId,
      });
    },

    async resolveLink(input: ResolveLinkInput): Promise<Record<string, unknown>> {
      return objectReply(await send(`/links/resolve?link=${encodeURIComponent(input.link)}`));
    },

    async write(input: WriteInput): Promise<CreateArtifactResponse | Record<string, unknown>> {
      const { text, kind, title, artifactId, expectedRevisionId } = input;
      const titleField = title === undefined ? {} : { title };
      if (expectedRevisionId === undefined) {
        if (artifactId !== undefined) return refusal("expected_revision_id_required", { artifactId });
        const response = await send("/artifacts", {
          method: "POST",
          body: JSON.stringify({ text, ...(kind === undefined ? {} : { kind }), ...titleField }),
        });
        if (!response.ok) return failure(response.payload, response.status);
        return parse<CreateArtifactResponse>(v1ArtifactUpdateResponseSchema, response.payload, {});
      }
      if (artifactId === undefined) return refusal("artifact_id_required_for_expected_revision", {});
      const target = kind ?? (await kindOf(artifactId));
      const capabilities = capabilitiesFor(target);
      if (capabilities === null) return refusal("wrong_kind", { artifactId });
      if (acceptsTextOperations(target)) {
        const response = await send(`/artifacts/${encodeURIComponent(artifactId)}/document`, {
          method: "PUT",
          body: JSON.stringify({ text, expectedRevisionId }),
        });
        if (!response.ok) {
          if (object(response.payload).error === "concurrent_edit")
            return refusal("concurrent_edit", { artifactId, ...(await currentRevision(artifactId)) });
          return failure(response.payload, response.status);
        }
        const saved = parse<SavedRevision>(savedRevisionSchema, response.payload, { artifactId });
        return {
          artifactId,
          revisionId: saved.revisionId,
          revisionNumber: saved.revisionNumber,
          sizeBytes: saved.sizeBytes,
          sha256: saved.sha256,
        };
      }
      const response = await send(`/artifacts/${encodeURIComponent(artifactId)}`, {
        method: "PUT",
        body: JSON.stringify({ text, kind: target, expectedRevisionId, ...titleField }),
      });
      if (!response.ok) return failure(response.payload, response.status);
      return parse<CreateArtifactResponse>(v1ArtifactUpdateResponseSchema, response.payload, { artifactId });
    },
  };
}
