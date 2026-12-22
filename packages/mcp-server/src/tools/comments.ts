import { z } from "zod";
import { acceptsComments, rendersDoc } from "@artiflow/domain/kinds";
import { commentTabOf, commentsOnTab, storedCommentTab } from "@artiflow/domain/comment-tabs";
import type { Scene, SceneV2 } from "@artiflow/domain/scene";
import { McpRollback, type McpCommentDocument, type McpCommentRow, type McpExecutor } from "@artiflow/mcp-server/ports";
import type { LoadedScene, SceneOutcome } from "@artiflow/domain/scene-handlers";
import {
  acceptsSceneAnchors,
  anchorKindsForDocument,
  anchorKindAllowed,
  anchorShapeIsValid,
  artboardAnchorNeedsRedactionOf,
  artboardAnchorRefusalOf,
  artboardAnchorSourceIdOf,
  artboardSourceIsReadable,
  isArtboardAnchor,
  pinnedArtboardAnchorSourceOf,
  redactArtboardAnchor,
  isSceneAnchor,
  sceneAnchorIsOrphaned,
  sceneAnchorRefusal,
  type AnyCommentAnchor,
  type ArtboardPointAnchor,
  type SceneAnchor,
} from "@artiflow/domain/comment-anchors";
import { commentAnchorSchema } from "@artiflow/contracts/comments";
import { sceneArtboardIdentitiesOf } from "@artiflow/domain/scene-artboard";
import { UUID_RE, refusal, reply, replyWith, type ToolReply } from "@artiflow/mcp-server/constants";
import { tabIdSchema, objectRecord } from "./input-values.ts";
import { sceneRefusalOf } from "./refusal-replies.ts";
import { type ToolContext } from "./tool-context.ts";

class RollbackReply extends McpRollback<ToolReply> {}

export function registerCommentTools(context: ToolContext): void {
  const { server, options, claims, scope, readScope, allow } = context;
  const { backend } = options;
  const { maxCommentBody: MAX_COMMENT_BODY, maxCommentQuote: MAX_COMMENT_QUOTE } = backend.caps;
  const {
    commentDocument,
    findComment: backendFindComment,
    currentRevision,
    insertComment,
    listComments,
    setCommentResolved,
    commentTransaction,
    listNotifications,
  } = backend;
  const currentSceneOf = (userId: string, artifactId: string): Promise<Scene | SceneV2 | null> =>
    backend.scene.load(userId, artifactId).then((loaded) => (loaded.ok ? loaded.value.scene : null));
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
    if (!acceptsComments(row.kind))
      return refusal("wrong_kind", "artifact_kind_not_supported", { artifactId, kind: row.kind });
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
      const markdown = rendersDoc(gate.kind);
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
        if (!isArtboardAnchor(anchor)) return anchorShapeIsValid(anchor) ? (anchor as AnyCommentAnchor) : null;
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
      return replyWith(objectRecord(listed), {
        external: ["groups[].artifactTitle", "groups[].events[].actorName"],
      });
    },
  );
  server.registerTool(
    "artifact_add_comment",
    {
      title: "Comment on a document anchor",
      description: `Comment on a visible document by anchor: doc (validated against the current Docs draft), html element or page-point, canvas board-point, artboard-point or interior-point, deck slide-point or artboard-point; tabId defaults to main. Returns the root. Requires ${scope}. Rules: howto topic "comments".`,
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
      if (anchor.kind === "doc") {
        if (!UUID_RE.test(artifactId))
          return refusal("invalid_artifact_id", "artifactId must be a canonical lowercase uuid (8-4-4-4-12 hex)");
        const addDoc = backend.docCommentAdd;
        if (addDoc === undefined) return refusal("unavailable", "doc_backend_unavailable", { artifactId });
        const rejected = bodyError(body);
        if (rejected) return rejected;
        const added = await addDoc({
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
      if (tabId !== undefined && !rendersDoc(doc.kind))
        return refusal("unknown_tab", "document_has_no_tabs", { artifactId, kind: doc.kind });
      type PreparedAnchor =
        | { kind: "scene"; anchor: SceneAnchor; loaded: SceneOutcome<LoadedScene> }
        | { kind: "artboard"; anchor: ArtboardPointAnchor; loaded: SceneOutcome<LoadedScene> }
        | { kind: "plain" };
      const prepareAnchor = async (): Promise<PreparedAnchor> => {
        if (isSceneAnchor(anchor))
          return { kind: "scene", anchor, loaded: await backend.scene.load(access.userId, artifactId) };
        if (isArtboardAnchor(anchor))
          return { kind: "artboard", anchor, loaded: await backend.scene.load(access.userId, artifactId) };
        return { kind: "plain" };
      };
      for (let attempt = 0; ; attempt += 1) {
        const preRevision = (await currentRevision(undefined, artifactId, true)) ?? null;
        const prepared = await prepareAnchor();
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
          if (prepared.kind === "artboard" && (preRevision === null || preRevision.id !== revision.id))
            return retryConflict();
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
        description: `Set or clear resolvedAt on an owned Doc's root comment: resolve marks the thread resolved and unresolve reopens it. Returns the comment id. Requires ${scope}. Rules: howto topic "comments".`,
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
