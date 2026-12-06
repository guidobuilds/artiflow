import { Hono, type Context } from "hono";
import type { AppDb, AppTx, Database } from "../adapters/postgres/db/client.ts";
import {
  commentDocument,
  currentRevision,
  deleteComment,
  findComment,
  insertComment,
  listComments,
  setCommentResolved,
  type CommentDocument,
} from "../adapters/postgres/comments-repo.ts";
import type { createAuth } from "../auth.ts";
import { MAX_ARTIFACT_BYTES, MAX_COMMENT_BODY, MAX_COMMENT_QUOTE } from "../adapters/postgres/db/artifact-schema.ts";
import { artifactStoreFor, getRevisionBytes } from "../adapters/storage/s3.ts";
import { decodeMarkdownText } from "@artiflow/domain/markdown";
import { artifactPermissions } from "@artiflow/domain/comment-permissions";
import { cookieMutationGuard, isUuid, Rollback } from "../http/index.ts";
import { readPrincipal } from "../http/principal.ts";
import {
  commentAnchorSchema,
  type CommentAnchorWire,
  type CommentListResponse,
  type CommentMutationResponse,
} from "@artiflow/contracts/comments";
import type { Storage } from "../adapters/storage/client.ts";
import {
  acceptsSceneAnchors,
  anchorKindAllowed,
  anchorText,
  artboardAnchorNeedsRedactionOf,
  artboardAnchorRefusalOf,
  artboardAnchorSourceIdOf,
  artboardSourceIsReadable,
  isArtboardAnchor,
  isBlockAnchor,
  isInteriorAnchor,
  isSceneAnchor,
  redactArtboardAnchor,
  redactInteriorAnchor,
  sceneAnchorIsOrphaned,
  sceneAnchorRefusal,
} from "@artiflow/domain/comment-anchors";
import type { Scene, SceneV2 } from "@artiflow/domain/scene";
import { drizzleDocumentStore } from "../adapters/postgres/documents-store.ts";
import { ensureBlocks, isTabId, MAIN_TAB_ID, openDraft, type DocumentStore } from "../domain/documents/service.ts";
import { tabHeadRevisionOf } from "../domain/revisions.ts";
import { blockAnchorRefusalOf, resolvedBlockAnchorOf, type BlockSpan } from "../domain/comments/block-anchors.ts";
import { interiorAnchorNeedsRedactionOf, interiorAnchorRefusalOf } from "@artiflow/domain/interior-anchors";
import { artboardIdentitiesOf } from "../viewer/render-scene.ts";
import { commentTabOf, commentsOnTab, storedCommentTab } from "@artiflow/domain/comment-tabs";
import { rendersInlineMarkdown } from "@artiflow/domain/kinds";

type Options = {
  database: Database;
  auth: ReturnType<typeof createAuth>;
  storage: Storage;
  publicOrigin: string;
  principal?: true;
  documentStore?: DocumentStore;
};

type Doc = CommentDocument;
type Row = Awaited<ReturnType<typeof listComments>>[number];

const canComment = (doc: Doc) => artifactPermissions(doc.access).comment;

export function createCommentsApp({ database, auth, storage, publicOrigin, principal, documentStore }: Options) {
  const db = database.db;
  const documents = documentStore ?? drizzleDocumentStore(database);
  const app = new Hono();
  const currentScene = async (artifactId: string): Promise<Scene | SceneV2 | null> => {
    const opened = await openDraft({ store: documents, artifactStore: artifactStoreFor(storage), artifactId });
    return opened.ok ? opened.value.scene : null;
  };
  const currentMarkdown = async (
    artifactId: string,
    tabId?: string,
  ): Promise<{ text: string; blocks: BlockSpan[] } | null> => {
    const opened = await openDraft({ store: documents, artifactStore: artifactStoreFor(storage), artifactId, tabId });
    if (!opened.ok || opened.value.scene !== null) return null;
    const ensured = await ensureBlocks({ store: documents, artifactId, tabId });
    if (!ensured.ok) return null;
    const blocks = ensured.value
      .filter((row) => row.deletedAt === null)
      .map((row) => ({ blockId: row.blockId, line: row.line, endLine: row.endLine }));
    return { text: opened.value.text, blocks };
  };
  const revisedTextOf = async (
    revision: NonNullable<Awaited<ReturnType<typeof currentRevision>>>,
  ): Promise<string | null> => {
    const read = await getRevisionBytes({
      storage,
      storageKey: revision.storageKey,
      sha256: revision.sha256,
      maxBytes: MAX_ARTIFACT_BYTES,
    });
    if (!read.ok) return null;
    const decoded = decodeMarkdownText(read.value.bytes);
    return decoded.ok ? decoded.text : null;
  };
  const tabScopeOf = async (doc: Doc, raw: unknown): Promise<string | null | undefined> => {
    if (raw === undefined) return null;
    if (!rendersInlineMarkdown(doc.kind) || !isTabId(raw)) return undefined;
    if (raw === MAIN_TAB_ID) return raw;
    const tabs = (await documents.readTabs?.(doc.id)) ?? [];
    return tabs.some((tab) => tab.tabId === raw) ? raw : undefined;
  };
  const guard = (c: Context): Response | null => {
    if (principal) return null;
    const rejected = cookieMutationGuard(c, publicOrigin);
    return rejected === null
      ? null
      : rejected === "origin_not_allowed"
        ? c.json({ error: rejected }, 403)
        : c.json({ error: rejected }, 415);
  };
  const gate = async (c: Context, query: AppDb | AppTx, lock = false) => {
    const id = c.req.param("id") ?? "";
    const commentId = c.req.param("commentId");
    if (!isUuid(id) || (commentId !== undefined && !isUuid(commentId))) return c.json({ error: "not_found" }, 404);
    const bearerUserId = principal ? readPrincipal(c.req.raw.headers)?.userId : undefined;
    const userId = bearerUserId ?? (await auth.api.getSession({ headers: c.req.raw.headers }))?.user?.id;
    if (!userId) return c.json({ error: "unauthorized" }, 401);
    const doc = await commentDocument(query, userId, id, "shared", lock);
    if (!doc) return c.json({ error: "not_found" }, 404);
    return { doc, userId };
  };
  app.get("/api/artifacts/:id/comments", async (c) => {
    const result = await gate(c, db);
    if (result instanceof Response) return result;
    const { doc, userId } = result;
    const requestedTab = await tabScopeOf(doc, c.req.query("tab"));
    if (requestedTab === undefined) return c.json({ error: "unknown_tab" }, 400);
    const markdown = rendersInlineMarkdown(doc.kind);
    const allRows = await listComments(db, doc.id, true);
    const rows = requestedTab === null || !markdown ? allRows : commentsOnTab(allRows, requestedTab);
    const scene = acceptsSceneAnchors(doc.kind) ? await currentScene(doc.id) : null;
    const identities = scene === null ? {} : artboardIdentitiesOf(scene);
    const readable = new Map<string, boolean>();
    if (scene !== null) {
      const sources = new Set(
        rows.flatMap((row) => {
          const anchor = row.anchor;
          const sourceId = isArtboardAnchor(anchor) ? artboardAnchorSourceIdOf(identities[anchor.boardId]) : null;
          return sourceId === null ? [] : [sourceId];
        }),
      );
      await Promise.all(
        [...sources].map(async (sourceId) => {
          const sourceDocument = await commentDocument(db, userId, sourceId, "shared");
          readable.set(sourceId, artboardSourceIsReadable(sourceDocument));
        }),
      );
    }
    const anchorOf = (anchor: unknown): unknown => {
      const readableSource = (sourceId: string): boolean => readable.get(sourceId) === true;
      if (isInteriorAnchor(anchor))
        return interiorAnchorNeedsRedactionOf(identities[anchor.frameId], readableSource)
          ? redactInteriorAnchor(anchor)
          : anchor;
      if (!isArtboardAnchor(anchor)) return anchor;
      return artboardAnchorNeedsRedactionOf(identities[anchor.boardId], anchor, readableSource)
        ? redactArtboardAnchor(anchor)
        : anchor;
    };
    const roots = rows.filter((row) => row.parentId === null);
    const tabMarkdown = new Map<string, { text: string; blocks: BlockSpan[] } | null>();
    if (anchorKindAllowed(doc.kind, "block")) {
      const anchoredTabs = roots.filter((row) => isBlockAnchor(row.anchor)).map((row) => commentTabOf(row));
      for (const tabId of new Set(anchoredTabs))
        tabMarkdown.set(tabId, await currentMarkdown(doc.id, tabId === MAIN_TAB_ID ? undefined : tabId));
    }
    const blockStateOf = (anchor: unknown, tabId: string): { anchor: unknown; orphaned: boolean } | null => {
      if (!isBlockAnchor(anchor)) return null;
      const tab = tabMarkdown.get(tabId) ?? null;
      const block = tab?.blocks.find((candidate) => candidate.blockId === anchor.blockId);
      const resolved = tab === null || block === undefined ? null : resolvedBlockAnchorOf(tab.text, block, anchor);
      return resolved === null ? { anchor, orphaned: true } : { anchor: { ...anchor, ...resolved }, orphaned: false };
    };
    const wireOf = (anchor: unknown, tabId: string): unknown => blockStateOf(anchor, tabId)?.anchor ?? anchorOf(anchor);
    const orphanedOf = (anchor: unknown, tabId: string): boolean | undefined =>
      blockStateOf(anchor, tabId)?.orphaned ?? (scene === null ? undefined : sceneAnchorIsOrphaned(scene, anchor));
    const serialize = (row: Row) => ({
      id: row.id,
      authorId: row.authorId,
      author: { id: row.authorId, name: row.authorName ?? "", image: row.authorImage ?? null },
      anchor: (wireOf(row.anchor, commentTabOf(row)) ?? null) as CommentAnchorWire | null,
      body: row.body,
      resolvedAt: row.resolvedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      canDelete: doc.ownerId === userId || row.authorId === userId,
    });
    const visibleRoots = canComment(doc) ? roots : roots.filter((row) => !isInteriorAnchor(row.anchor));
    return c.json({
      canComment: canComment(doc),
      comments: visibleRoots.map((row) => {
        const orphaned = orphanedOf(row.anchor, commentTabOf(row));
        return {
          ...serialize(row),
          tabId: markdown ? commentTabOf(row) : null,
          ...(orphaned === undefined ? {} : { orphaned }),
          replies: rows.filter((reply) => reply.parentId === row.id).map(serialize),
        };
      }),
    } satisfies CommentListResponse);
  });
  type Gate = { doc: Doc; userId: string };
  const mutate = async (c: Context, action: (client: AppTx, result: Gate) => Promise<Response>) => {
    const rejected = guard(c);
    if (rejected) return rejected;
    try {
      return await db.transaction(async (tx) => {
        const result = await gate(c, tx, true);
        const response = result instanceof Response ? result : await action(tx, result);
        if (response.status >= 400) throw new Rollback(response);
        return response;
      });
    } catch (error) {
      if (error instanceof Rollback) return error.carried;
      throw error;
    }
  };
  app.post("/api/artifacts/:id/comments", (c) =>
    mutate(c, async (client, { doc, userId }) => {
      if (!canComment(doc)) return c.json({ error: "forbidden" }, 403);
      const body = (await c.req.json().catch(() => null)) as {
        anchor?: unknown;
        body?: unknown;
        parentId?: string | null;
        tabId?: unknown;
        expectedRevisionId?: unknown;
      } | null;
      if (typeof body?.body !== "string" || !body.body.trim()) return c.json({ error: "body_required" }, 400);
      if (Array.from(body.body).length > MAX_COMMENT_BODY) return c.json({ error: "too_large" }, 413);
      const parentId = body.parentId ?? null;
      if (parentId !== null && !isUuid(parentId)) return c.json({ error: "comment_not_found" }, 404);
      if (parentId === null && body.anchor === undefined) return c.json({ error: "root_requires_anchor" }, 400);
      if (parentId !== null && body.anchor !== undefined) return c.json({ error: "reply_has_no_anchor" }, 400);
      if (parentId !== null && body.tabId !== undefined) return c.json({ error: "reply_has_no_tab" }, 400);
      const requestedTab = await tabScopeOf(doc, body.tabId);
      if (requestedTab === undefined) return c.json({ error: "unknown_tab" }, 400);
      const anchorTabId = requestedTab === null || requestedTab === MAIN_TAB_ID ? undefined : requestedTab;
      const rawAnchor = body.anchor;
      const parsedAnchor = rawAnchor === undefined ? null : commentAnchorSchema.safeParse(rawAnchor);
      if (parsedAnchor && !parsedAnchor.success) {
        const rawQuote =
          typeof rawAnchor === "object" && rawAnchor !== null
            ? (rawAnchor as { quotedText?: unknown }).quotedText
            : undefined;
        if (typeof rawQuote === "string" && Array.from(rawQuote).length > MAX_COMMENT_QUOTE)
          return c.json({ error: "too_large" }, 413);
        return c.json({ error: "invalid_anchor" }, 400);
      }
      if (parsedAnchor && !anchorKindAllowed(doc.kind, parsedAnchor.data.kind))
        return c.json({ error: "unsupported_anchor_kind" }, 400);
      if (parentId !== null) {
        const parent = await findComment(client, doc.id, parentId);
        if (!parent) return c.json({ error: "comment_not_found" }, 404);
        if (parent.parentId !== null) return c.json({ error: "nested_reply" }, 400);
      }
      const revision = await currentRevision(client, doc.id);
      if (!revision) return c.json({ error: "no_current_revision" }, 409);
      const anchor = parsedAnchor ? parsedAnchor.data : null;
      if (anchor?.kind === "text-range") {
        const text =
          anchorTabId === undefined
            ? await revisedTextOf(revision)
            : ((await currentMarkdown(doc.id, anchorTabId))?.text ?? null);
        if (text === null) return c.json({ error: "artifact_unavailable" }, 500);
        const selected = anchorText(text, anchor);
        if (selected === null) return c.json({ error: "invalid_anchor" }, 400);
        if (Array.from(anchor.quotedText).length > MAX_COMMENT_QUOTE) return c.json({ error: "too_large" }, 413);
        if (selected !== anchor.quotedText) return c.json({ error: "anchor_mismatch" }, 400);
      }
      if (anchor?.kind === "block") {
        const markdown = await currentMarkdown(doc.id, anchorTabId);
        if (markdown === null) return c.json({ error: "artifact_unavailable" }, 500);
        if (blockAnchorRefusalOf(markdown.text, markdown.blocks, anchor) !== null)
          return c.json({ error: "unknown_block" }, 400);
      }
      if (anchor !== null && isSceneAnchor(anchor)) {
        const scene = await currentScene(doc.id);
        if (scene === null) return c.json({ error: "artifact_unavailable" }, 500);
        if (sceneAnchorRefusal(scene, anchor) !== null) return c.json({ error: "unknown_node" }, 400);
      }
      if (anchor !== null && isArtboardAnchor(anchor)) {
        const scene = await currentScene(doc.id);
        if (scene === null) return c.json({ error: "artifact_unavailable" }, 500);
        if (!scene.frames.some((candidate) => candidate.id === anchor.boardId))
          return c.json({ error: "unknown_frame" }, 400);
        const identity = artboardIdentitiesOf(scene)[anchor.boardId];
        if (identity === undefined) return c.json({ error: "unknown_source" }, 400);
        const refusal = artboardAnchorRefusalOf(identity, anchor);
        if (refusal !== null) return c.json({ error: refusal }, 400);
        const sourceId = artboardAnchorSourceIdOf(identity);
        if (sourceId !== null) {
          const sourceDocument = await commentDocument(client, userId, sourceId, "shared");
          if (!artboardSourceIsReadable(sourceDocument)) return c.json({ error: "source_unavailable" }, 403);
        }
      }
      if (anchor !== null && isInteriorAnchor(anchor)) {
        const scene = await currentScene(doc.id);
        if (scene === null) return c.json({ error: "artifact_unavailable" }, 500);
        if (!scene.frames.some((candidate) => candidate.id === anchor.frameId))
          return c.json({ error: "unknown_frame" }, 400);
        const identity = artboardIdentitiesOf(scene)[anchor.frameId];
        const refusal = interiorAnchorRefusalOf(identity);
        if (refusal !== null) return c.json({ error: refusal }, 400);
        const sourceId = artboardAnchorSourceIdOf(identity);
        if (sourceId !== null) {
          const sourceDocument = await commentDocument(client, userId, sourceId, "shared");
          if (!artboardSourceIsReadable(sourceDocument)) return c.json({ error: "source_unavailable" }, 403);
        }
      }
      if (parentId === null) {
        const expectedRevisionId = typeof body.expectedRevisionId === "string" ? body.expectedRevisionId.trim() : "";
        if (expectedRevisionId === "") return c.json({ error: "expected_revision_required" }, 400);
        const head =
          anchorTabId === undefined
            ? revision.id
            : ((await tabHeadRevisionOf({ db, documents, artifactId: doc.id, tabId: anchorTabId }))?.revisionId ??
              null);
        if (head === null) return c.json({ error: "no_current_revision" }, 409);
        if (expectedRevisionId !== head) return c.json({ error: "revision_conflict" }, 409);
      }
      const inserted = await insertComment(client, {
        artifactId: doc.id,
        authorId: userId,
        parentId,
        anchor,
        tabId: storedCommentTab(requestedTab),
        revisionId: parentId === null ? revision.id : null,
        body: body.body,
      });
      return c.json({ id: inserted.id } satisfies CommentMutationResponse, 201);
    }),
  );
  for (const operation of ["resolve", "unresolve"] as const) {
    app.post(`/api/artifacts/:id/comments/:commentId/${operation}`, (c) =>
      mutate(c, async (client, { doc, userId }) => {
        if (!artifactPermissions(doc.access).resolve) return c.json({ error: "forbidden" }, 403);
        const id = c.req.param("commentId");
        const row = await findComment(client, doc.id, id);
        if (!row) return c.json({ error: "comment_not_found" }, 404);
        if (row.parentId !== null) return c.json({ error: "root_required" }, 400);
        await setCommentResolved(client, id, operation === "resolve", userId);
        return c.json({ id } satisfies CommentMutationResponse);
      }),
    );
  }
  app.delete("/api/artifacts/:id/comments/:commentId", (c) =>
    mutate(c, async (client, { doc, userId }) => {
      const id = c.req.param("commentId");
      const row = await findComment(client, doc.id, id);
      if (!row) return c.json({ error: "comment_not_found" }, 404);
      if (!artifactPermissions(doc.access).deleteAny && row.authorId !== userId)
        return c.json({ error: "forbidden" }, 403);
      await deleteComment(client, id);
      return c.json({ id } satisfies CommentMutationResponse);
    }),
  );
  return app;
}
