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
  tabHeadRevision,
  type CommentDocument,
} from "../adapters/postgres/comments-repo.ts";
import type { createAuth } from "../auth.ts";
import { MAX_ARTIFACT_BYTES, MAX_COMMENT_BODY, MAX_COMMENT_QUOTE } from "../adapters/postgres/db/artifact-schema.ts";
import { parseDocumentFormatVersion, readRevisionBytes } from "@artiflow/domain/doc-readers";
import { artifactPermissions } from "@artiflow/domain/comment-permissions";
import { cookieMutationGuard, isUuid, Rollback } from "../http/index.ts";
import { readPrincipal } from "../http/principal.ts";
import {
  commentAnchorSchema,
  type CommentAnchorWire,
  type CommentListResponse,
  type CommentMutationResponse,
} from "@artiflow/contracts/comments";
import type { ArtifactStore } from "../domain/storage/artifact-store.ts";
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
  type AnyCommentAnchor,
} from "@artiflow/domain/comment-anchors";
import type { Scene, SceneV2 } from "@artiflow/domain/scene";
import { drizzleDocumentStore } from "../adapters/postgres/documents-store.ts";
import {
  ensureBlocks,
  isTabId,
  MAIN_TAB_ID,
  openDraft,
  type DocumentStore,
  type TabRecord,
} from "../domain/documents/service.ts";
import { blockAnchorRefusalOf, resolvedBlockAnchorOf, type BlockSpan } from "../domain/comments/block-anchors.ts";
import { interiorAnchorNeedsRedactionOf, interiorAnchorRefusalOf } from "@artiflow/domain/interior-anchors";
import { artboardIdentitiesOf } from "../viewer/render-scene.ts";
import { commentTabOf, commentsOnTab, storedCommentTab } from "@artiflow/domain/comment-tabs";
import { rendersInlineMarkdown } from "@artiflow/domain/kinds";

type Options = {
  database: Database;
  auth: ReturnType<typeof createAuth>;
  store: ArtifactStore;
  publicOrigin: string;
  principal?: true;
  documentStore?: DocumentStore;
};

type Doc = CommentDocument;
type Row = Awaited<ReturnType<typeof listComments>>[number];

const canComment = (doc: Doc) => artifactPermissions(doc.access).comment;

export function createCommentsApp({ database, auth, store, publicOrigin, principal, documentStore }: Options) {
  const db = database.db;
  const documents = documentStore ?? drizzleDocumentStore(database);
  const app = new Hono();
  const currentScene = async (artifactId: string): Promise<Scene | SceneV2 | null> => {
    const opened = await openDraft({ store: documents, artifactStore: store, artifactId });
    return opened.ok ? opened.value.scene : null;
  };
  const currentMarkdown = async (
    artifactId: string,
    tabId?: string,
  ): Promise<{ text: string; blocks: BlockSpan[] } | null> => {
    const opened = await openDraft({ store: documents, artifactStore: store, artifactId, tabId });
    if (!opened.ok || "doc" in opened.value || opened.value.scene !== null) return null;
    const ensured = await ensureBlocks({ store: documents, artifactId, tabId });
    if (!ensured.ok) return null;
    const blocks = ensured.value
      .filter((row) => row.deletedAt === null)
      .map((row) => ({ blockId: row.blockId, line: row.line, endLine: row.endLine }));
    return { text: opened.value.text, blocks };
  };
  type VersionRefusal = {
    status: 409;
    error: "unsupported_document_version" | "version_mismatch";
    formatVersion?: unknown;
    reason?: string;
  };
  const versionRefusalOf = async (artifactId: string, tabId?: string): Promise<VersionRefusal | null> => {
    const opened = await openDraft({ store: documents, artifactStore: store, artifactId, tabId });
    if (!opened.ok) {
      if (opened.reason !== "unsupported_document_version") return null;
      return {
        status: 409,
        error: "unsupported_document_version",
        ...(opened.formatVersion === undefined ? {} : { formatVersion: opened.formatVersion }),
      };
    }
    if ("doc" in opened.value)
      return { status: 409, error: "version_mismatch", formatVersion: 2, reason: "anchor_version_incompatible" };
    return null;
  };
  const refusalJson = (c: Context, refusal: VersionRefusal): Response =>
    c.json(
      {
        error: refusal.error,
        ...(refusal.reason === undefined ? {} : { reason: refusal.reason }),
        ...(refusal.formatVersion === undefined ? {} : { formatVersion: refusal.formatVersion }),
      },
      refusal.status,
    );
  const revisedTextOf = async (
    revision: NonNullable<Awaited<ReturnType<typeof currentRevision>>>,
  ): Promise<{ ok: true; text: string } | { ok: false; refusal?: VersionRefusal }> => {
    const parsed = parseDocumentFormatVersion(revision.formatVersion ?? 1);
    if (!parsed.ok)
      return {
        ok: false,
        refusal: {
          status: 409,
          error: "unsupported_document_version",
          ...(parsed.error.formatVersion === undefined ? {} : { formatVersion: parsed.error.formatVersion }),
        },
      };
    if (parsed.value !== 1)
      return {
        ok: false,
        refusal: {
          status: 409,
          error: "version_mismatch",
          formatVersion: parsed.value,
          reason: "anchor_version_incompatible",
        },
      };
    const read = await store.getRevision(revision.storageKey, revision.sha256, MAX_ARTIFACT_BYTES);
    if (!read.ok) return { ok: false };
    const decoded = readRevisionBytes(read.value.bytes, parsed.value);
    if (!decoded.ok)
      return decoded.error.code === "unsupported_document_version"
        ? {
            ok: false,
            refusal: { status: 409, error: "unsupported_document_version" },
          }
        : { ok: false };
    if (decoded.value.formatVersion !== 1)
      return {
        ok: false,
        refusal: { status: 409, error: "version_mismatch", formatVersion: 2, reason: "anchor_version_incompatible" },
      };
    return { ok: true, text: decoded.value.text };
  };
  const tabsOf = async (artifactId: string): Promise<TabRecord[]> => (await documents.readTabs?.(artifactId)) ?? [];
  const tabScopeOf = async (doc: Doc, raw: unknown): Promise<string | null | undefined> => {
    if (raw === undefined) return null;
    if (!rendersInlineMarkdown(doc.kind) || !isTabId(raw)) return undefined;
    if (raw === MAIN_TAB_ID) return raw;
    const tabs = await tabsOf(doc.id);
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
  type Access = { id: string; userId: string };
  const authorize = async (c: Context): Promise<Access | Response> => {
    const id = c.req.param("id") ?? "";
    const commentId = c.req.param("commentId");
    if (!isUuid(id) || (commentId !== undefined && !isUuid(commentId))) return c.json({ error: "not_found" }, 404);
    const bearerUserId = principal ? readPrincipal(c.req.raw.headers)?.userId : undefined;
    const userId = bearerUserId ?? (await auth.api.getSession({ headers: c.req.raw.headers }))?.user?.id;
    if (!userId) return c.json({ error: "unauthorized" }, 401);
    return { id, userId };
  };
  const gate = async (c: Context, query: AppDb | AppTx) => {
    const access = await authorize(c);
    if (access instanceof Response) return access;
    const doc = await commentDocument(query, access.userId, access.id, "shared");
    if (!doc) return c.json({ error: "not_found" }, 404);
    return { doc, userId: access.userId };
  };
  app.get("/api/artifacts/:id/comments", async (c) => {
    const result = await gate(c, db);
    if (result instanceof Response) return result;
    const { doc, userId } = result;
    const requestedTab = await tabScopeOf(doc, c.req.query("tab"));
    if (requestedTab === undefined) return c.json({ error: "unknown_tab" }, 400);
    const markdown = rendersInlineMarkdown(doc.kind);
    if (markdown) {
      const refusal = await versionRefusalOf(doc.id, requestedTab === null ? undefined : requestedTab);
      if (refusal !== null) return refusalJson(c, refusal);
    }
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
  const mutate = async <Prepared = undefined>(
    c: Context,
    action: (client: AppTx, result: Gate, prepared: Prepared) => Promise<Response>,
    prepare?: (context: Gate) => Promise<Prepared | Response>,
  ) => {
    const rejected = guard(c);
    if (rejected) return rejected;
    const access = await authorize(c);
    if (access instanceof Response) return access;
    let prepared = undefined as Prepared;
    if (prepare !== undefined) {
      const doc = await commentDocument(db, access.userId, access.id, "shared");
      if (!doc) return c.json({ error: "not_found" }, 404);
      const loaded = await prepare({ doc, userId: access.userId });
      if (loaded instanceof Response) return loaded;
      prepared = loaded;
    }
    try {
      return await db.transaction(async (tx) => {
        const doc = await commentDocument(tx, access.userId, access.id, "shared", true);
        const result = doc ? { doc, userId: access.userId } : c.json({ error: "not_found" }, 404);
        const response = result instanceof Response ? result : await action(tx, result, prepared);
        if (response.status >= 400) throw new Rollback(response);
        return response;
      });
    } catch (error) {
      if (error instanceof Rollback) return error.carried;
      throw error;
    }
  };
  type PreparedComment = {
    commentBody: string;
    parentId: string | null;
    requestedTab: string | null;
    anchorTabId: string | undefined;
    expectedRevisionId: string;
    anchor: AnyCommentAnchor | null;
    revisionBeforeId: string | null;
    loadedText: { text: string; blocks: BlockSpan[] } | null;
    loadedRevisionText: string | null;
    loadedScene: Scene | SceneV2 | null;
  };
  app.post("/api/artifacts/:id/comments", (c) =>
    mutate<PreparedComment>(
      c,
      async (client, { doc, userId }, prepared) => {
        if (!canComment(doc)) return c.json({ error: "forbidden" }, 403);
        const { commentBody, parentId, requestedTab, anchorTabId, expectedRevisionId, anchor } = prepared;
        if (parentId !== null) {
          const parent = await findComment(client, doc.id, parentId);
          if (!parent) return c.json({ error: "comment_not_found" }, 404);
          if (parent.parentId !== null) return c.json({ error: "nested_reply" }, 400);
        }
        const revision = await currentRevision(client, doc.id);
        if (!revision) return c.json({ error: "no_current_revision" }, 409);
        if (anchor?.kind === "text-range" && anchorTabId === undefined && prepared.revisionBeforeId !== revision.id)
          return c.json({ error: "revision_conflict" }, 409);
        if (anchor !== null) {
          if (anchor.kind === "text-range") {
            const text = anchorTabId === undefined ? prepared.loadedRevisionText : (prepared.loadedText?.text ?? null);
            if (text === null) return c.json({ error: "artifact_unavailable" }, 500);
            const selected = anchorText(text, anchor);
            if (selected === null) return c.json({ error: "invalid_anchor" }, 400);
            if (Array.from(anchor.quotedText).length > MAX_COMMENT_QUOTE) return c.json({ error: "too_large" }, 413);
            if (selected !== anchor.quotedText) return c.json({ error: "anchor_mismatch" }, 400);
          }
          if (anchor.kind === "block") {
            const markdown = prepared.loadedText;
            if (markdown === null) return c.json({ error: "artifact_unavailable" }, 500);
            if (blockAnchorRefusalOf(markdown.text, markdown.blocks, anchor) !== null)
              return c.json({ error: "unknown_block" }, 400);
          }
          if (isSceneAnchor(anchor)) {
            const scene = prepared.loadedScene;
            if (scene === null) return c.json({ error: "artifact_unavailable" }, 500);
            if (sceneAnchorRefusal(scene, anchor) !== null) return c.json({ error: "unknown_node" }, 400);
          }
          if (isArtboardAnchor(anchor)) {
            const scene = prepared.loadedScene;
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
          if (isInteriorAnchor(anchor)) {
            const scene = prepared.loadedScene;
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
        }
        if (parentId === null) {
          if (expectedRevisionId === "") return c.json({ error: "expected_revision_required" }, 400);
          const head =
            anchorTabId === undefined
              ? revision.id
              : ((await tabHeadRevision(client, doc.id, anchorTabId))?.revisionId ?? null);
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
          body: commentBody,
        });
        return c.json({ id: inserted.id } satisfies CommentMutationResponse, 201);
      },
      async ({ doc }) => {
        if (!canComment(doc)) return c.json({ error: "forbidden" }, 403);
        const body = (await c.req.json().catch(() => null)) as {
          anchor?: unknown;
          body?: unknown;
          parentId?: string | null;
          tabId?: unknown;
          expectedRevisionId?: unknown;
        } | null;
        if (body === null || typeof body.body !== "string" || !body.body.trim())
          return c.json({ error: "body_required" }, 400);
        const commentBody = body.body;
        if (Array.from(commentBody).length > MAX_COMMENT_BODY) return c.json({ error: "too_large" }, 413);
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
        const anchor = parsedAnchor ? parsedAnchor.data : null;
        const revisionBefore = anchor === null ? null : ((await currentRevision(db, doc.id)) ?? null);
        let loadedText: { text: string; blocks: BlockSpan[] } | null = null;
        let loadedRevisionText: string | null = null;
        let loadedScene: Scene | SceneV2 | null = null;
        if (anchor !== null && rendersInlineMarkdown(doc.kind)) {
          const refusal = await versionRefusalOf(doc.id, anchorTabId);
          if (refusal !== null) return refusalJson(c, refusal);
        }
        if (anchor !== null && revisionBefore !== null) {
          if (anchor.kind === "text-range") {
            if (anchorTabId === undefined) {
              const revised = await revisedTextOf(revisionBefore);
              if (!revised.ok) {
                if (revised.refusal !== undefined) return refusalJson(c, revised.refusal);
                return c.json({ error: "artifact_unavailable" }, 500);
              }
              loadedRevisionText = revised.text;
            } else {
              loadedText = await currentMarkdown(doc.id, anchorTabId);
            }
          } else if (anchor.kind === "block") {
            loadedText = await currentMarkdown(doc.id, anchorTabId);
          } else if (isSceneAnchor(anchor) || isArtboardAnchor(anchor) || isInteriorAnchor(anchor)) {
            loadedScene = await currentScene(doc.id);
          }
        }
        return {
          commentBody,
          parentId,
          requestedTab,
          anchorTabId,
          expectedRevisionId: typeof body.expectedRevisionId === "string" ? body.expectedRevisionId.trim() : "",
          anchor,
          revisionBeforeId: revisionBefore?.id ?? null,
          loadedText,
          loadedRevisionText,
          loadedScene,
        };
      },
    ),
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
