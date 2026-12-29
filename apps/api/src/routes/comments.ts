import { Hono, type Context } from "hono";
import type { AppDb, AppTx, Database } from "../adapters/postgres/db/client.ts";
import {
  commentDocument,
  currentRevision,
  databaseNow,
  deleteComment,
  findComment,
  insertComment,
  listComments,
  readArtifactCommentParticipants,
  readCommentUsers,
  readDocCommentDraftRow,
  readDocCommentDraftRows,
  setCommentAnchorAndTab,
  setCommentAssignee,
  setCommentReadBy,
  setCommentReactions,
  setCommentResolved,
  tabHeadRevision,
  updateCommentBody,
  type CommentDocument,
  type DocCommentDraftRow,
} from "../adapters/postgres/comments-repo.ts";
import type { createAuth } from "../auth.ts";
import { MAX_COMMENT_BODY, MAX_COMMENT_QUOTE } from "../adapters/postgres/db/artifact-schema.ts";
import { artifactPermissions } from "@artiflow/domain/comment-permissions";
import { Rollback } from "../application/rollback.ts";
import { cookieMutationGuard, isUuid } from "../http/index.ts";
import { readPrincipal } from "../http/principal.ts";
import {
  commentAnchorSchema,
  type CommentAnchorWire,
  type CommentListResponse,
  type CommentMutationResponse,
} from "@artiflow/contracts/comments";
import type { ArtifactStore } from "../application/storage/artifact-store.ts";
import {
  acceptsSceneAnchors,
  anchorKindAllowed,
  artboardAnchorNeedsRedactionOf,
  artboardAnchorRefusalOf,
  artboardAnchorSourceIdOf,
  artboardSourceIsReadable,
  anchorShapeIsValid,
  isArtboardAnchor,
  isDocAnchor,
  isInteriorAnchor,
  isSceneAnchor,
  redactArtboardAnchor,
  redactInteriorAnchor,
  sceneAnchorIsOrphaned,
  sceneAnchorRefusal,
  type AnyCommentAnchor,
} from "@artiflow/domain/comment-anchors";
import {
  docCommentReadAt,
  markDocCommentRead,
  mentionIdsOfCommentBody,
  normalizeReactionEmoji,
  resolveDocCommentAnchor,
  summarizeDocReactions,
  toggleDocReaction,
  validateDocCommentAnchor,
  type DocCommentAnchor,
  type DocCommentReadReceipt,
} from "@artiflow/domain/doc-comments";
import type { DocAnchor } from "@artiflow/domain/doc-operations";
import {
  addDocCommentAnchor,
  docDraftStateOf,
  normalizeDocMentions,
  normalizeDocReactions,
  normalizeDocReadReceipts,
  removeDocCommentAnchor,
  setDocCommentAnchorResolved,
} from "../application/comments/doc-comment-support.ts";
import type { Scene, SceneV2 } from "@artiflow/domain/scene";
import { drizzleDocumentStore } from "../adapters/postgres/documents-store.ts";
import { commentNotificationDrafts, recordDocNotifications } from "../application/notifications/notifications.ts";
import {
  isTabId,
  MAIN_TAB_ID,
  openDraft,
  type DocumentStore,
  type TabRecord,
} from "../application/documents/service.ts";
import { interiorAnchorNeedsRedactionOf, interiorAnchorRefusalOf } from "@artiflow/domain/interior-anchors";
import { artboardIdentitiesOf } from "../viewer/render-scene.ts";
import { commentTabOf, storedCommentTab } from "@artiflow/domain/comment-tabs";
import { acceptsComments, rendersDoc } from "@artiflow/domain/kinds";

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
  type VersionRefusal = {
    status: 409;
    error: "unsupported_document_version" | "version_mismatch";
    formatVersion?: unknown;
    reason?: string;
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
  const draftFormatOf = async (
    artifactId: string,
    tabId?: string,
  ): Promise<{ version: 2 } | { refusal: VersionRefusal } | null> => {
    const draft = await documents.readDraft(
      artifactId,
      tabId === undefined || tabId === MAIN_TAB_ID ? MAIN_TAB_ID : tabId,
    );
    if (draft === null) return null;
    if (draft.formatVersion !== 2)
      return {
        refusal: {
          status: 409,
          error: "version_mismatch",
          formatVersion: draft.formatVersion,
          reason: "anchor_version_incompatible",
        },
      };
    return { version: 2 };
  };
  const anchorFailure = (
    c: Context,
    reason: "invalid_anchor" | "unknown_node" | "anchor_mismatch" | "too_large",
  ): Response => {
    if (reason === "too_large") return c.json({ error: "too_large" }, 413);
    if (reason === "unknown_node") return c.json({ error: "unknown_node" }, 400);
    if (reason === "anchor_mismatch") return c.json({ error: "anchor_mismatch" }, 400);
    return c.json({ error: "invalid_anchor" }, 400);
  };
  const activeMentionIds = async (query: AppDb | AppTx, ids: readonly string[]): Promise<string[] | null> => {
    const unique = [...new Set(ids)].sort();
    if (unique.length === 0) return [];
    const users = await readCommentUsers(query, unique);
    if (users.length !== unique.length) return null;
    if (users.some((entry) => entry.status !== "active" || entry.banned === true)) return null;
    return unique;
  };
  const authorOf = (entry: { id: string; name: string; image: string | null }) => ({
    id: entry.id,
    name: entry.name,
    image: entry.image,
  });
  const docReadAtOf = (row: { readBy?: unknown; updatedAt: Date }, userId: string): string | null => {
    const receipts = normalizeDocReadReceipts(row.readBy);
    const readAt = docCommentReadAt(receipts, userId);
    if (readAt === null) return null;
    const parsed = Date.parse(readAt);
    if (!Number.isFinite(parsed)) return null;
    return parsed >= row.updatedAt.getTime() ? readAt : null;
  };
  const keepOwnRead = async (
    client: Parameters<typeof setCommentReadBy>[0],
    row: { id: string; readBy?: unknown; updatedAt: Date },
    userId: string,
  ): Promise<void> => {
    if (docReadAtOf(row, userId) === null) return;
    const readAt = (await databaseNow(client)).toISOString();
    const receipts = markDocCommentRead(normalizeDocReadReceipts(row.readBy), { userId, readAt });
    await setCommentReadBy(client, row.id, receipts as DocCommentReadReceipt[]);
  };
  const draftByIdOf = (drafts: readonly DocCommentDraftRow[]): Map<string, DocCommentDraftRow> =>
    new Map(drafts.map((draft) => [draft.tabId, draft]));
  const effectiveTabOfRoot = (
    row: { id: string; tabId: string | null },
    draftsById: ReadonlyMap<string, DocCommentDraftRow>,
  ): string => {
    for (const draft of draftsById.values()) {
      if (draft.anchors.some((anchor) => anchor.id === row.id)) return draft.tabId;
    }
    return commentTabOf(row);
  };
  const tabsOf = async (artifactId: string): Promise<TabRecord[]> => (await documents.readTabs?.(artifactId)) ?? [];
  const tabScopeOf = async (doc: Doc, raw: unknown): Promise<string | null | undefined> => {
    if (raw === undefined) return null;
    if (!rendersDoc(doc.kind) || !isTabId(raw)) return undefined;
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
    if (!acceptsComments(doc.kind)) return c.json({ error: "wrong_kind" }, 409);
    return { doc, userId: access.userId };
  };
  app.get("/api/artifacts/:id/comments", async (c) => {
    const result = await gate(c, db);
    if (result instanceof Response) return result;
    const { doc, userId } = result;
    const requestedTab = await tabScopeOf(doc, c.req.query("tab"));
    if (requestedTab === undefined) return c.json({ error: "unknown_tab" }, 400);
    const markdown = rendersDoc(doc.kind);
    const normalizedOpenTab = requestedTab === null ? undefined : requestedTab;
    let structured = false;
    if (markdown) {
      const format = await draftFormatOf(doc.id, normalizedOpenTab);
      if (format !== null && "refusal" in format) return refusalJson(c, format.refusal);
      structured = format !== null && format.version === 2;
    }
    const allRows = await listComments(db, doc.id, true);
    const allRoots = allRows.filter((row) => row.parentId === null);
    let structuredDrafts: DocCommentDraftRow[] = [];
    let structuredDraftsById = new Map<string, DocCommentDraftRow>();
    if (structured) {
      if (allRoots.some((row) => !isDocAnchor(row.anchor)))
        return refusalJson(c, {
          status: 409,
          error: "version_mismatch",
          formatVersion: 2,
          reason: "anchor_version_incompatible",
        });
      structuredDrafts = await readDocCommentDraftRows(db, doc.id);
      structuredDraftsById = draftByIdOf(structuredDrafts);
    }
    const docAnchorById = new Map<string, DocAnchor>();
    for (const draft of structuredDrafts) {
      for (const anchor of draft.anchors) docAnchorById.set(anchor.id, anchor);
    }
    const effectiveTabs = new Map<string, string>();
    for (const root of allRoots)
      effectiveTabs.set(root.id, structured ? effectiveTabOfRoot(root, structuredDraftsById) : commentTabOf(root));
    const tabRoots = new Set(
      allRoots
        .filter((row) =>
          requestedTab === null || !markdown
            ? true
            : structured
              ? effectiveTabs.get(row.id) === requestedTab
              : commentTabOf(row) === requestedTab,
        )
        .map((row) => row.id),
    );
    const rows =
      requestedTab === null || !markdown
        ? allRows
        : allRows.filter((row) => (row.parentId === null ? tabRoots.has(row.id) : tabRoots.has(row.parentId)));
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
    const anchorOf = (anchor: unknown): CommentAnchorWire | null => {
      const readableSource = (sourceId: string): boolean => readable.get(sourceId) === true;
      if (isInteriorAnchor(anchor))
        return interiorAnchorNeedsRedactionOf(identities[anchor.frameId], readableSource)
          ? redactInteriorAnchor(anchor)
          : anchor;
      if (isArtboardAnchor(anchor))
        return artboardAnchorNeedsRedactionOf(identities[anchor.boardId], anchor, readableSource)
          ? redactArtboardAnchor(anchor)
          : anchor;
      return anchorShapeIsValid(anchor) ? (anchor as CommentAnchorWire) : null;
    };
    const roots = rows.filter((row) => row.parentId === null);
    const wireOf = (anchor: unknown, _tabId: string): CommentAnchorWire | null => anchorOf(anchor);
    const orphanedOf = (anchor: unknown, _tabId: string): boolean | undefined =>
      scene === null ? undefined : sceneAnchorIsOrphaned(scene, anchor);
    const usersById = new Map<string, { id: string; name: string; image: string | null }>();
    if (structured) {
      const ids = new Set<string>();
      for (const row of rows) {
        if (typeof row.assigneeId === "string" && row.assigneeId.length > 0) ids.add(row.assigneeId);
        for (const id of normalizeDocMentions(row.mentions)) ids.add(id);
      }
      const users = await readCommentUsers(db, [...ids]);
      for (const entry of users) usersById.set(entry.id, authorOf(entry));
    }
    const serialize = (row: Row) => {
      const card = {
        id: row.id,
        authorId: row.authorId,
        author: { id: row.authorId, name: row.authorName ?? "", image: row.authorImage ?? null },
        anchor: (wireOf(row.anchor, commentTabOf(row)) ?? null) as CommentAnchorWire | null,
        body: row.body,
        resolvedAt: row.resolvedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        canDelete: doc.ownerId === userId || row.authorId === userId,
      };
      if (!structured) return card;
      let anchor = row.anchor;
      let orphaned: boolean | undefined;
      if (isDocAnchor(row.anchor)) {
        const docAnchor = docAnchorById.get(row.id) ?? null;
        const draft = docAnchor === null ? null : (structuredDraftsById.get(docAnchor.tabId) ?? null);
        const state = draft === null ? null : docDraftStateOf(draft);
        if (state === null) {
          orphaned = true;
        } else {
          const resolved = resolveDocCommentAnchor({
            state,
            anchor: row.anchor as DocCommentAnchor,
            docAnchor,
          });
          anchor = resolved.anchor;
          orphaned = resolved.orphaned;
        }
      } else if (row.parentId === null) {
        orphaned = true;
      }
      const mentionIds = normalizeDocMentions(row.mentions);
      const mentionAuthors = mentionIds.flatMap((id) => {
        const entry = usersById.get(id);
        return entry === undefined ? [] : [entry];
      });
      const assignee = row.assigneeId === null ? null : (usersById.get(row.assigneeId) ?? null);
      return {
        ...card,
        anchor: (anchor ?? null) as CommentAnchorWire | null,
        editedAt: row.editedAt?.toISOString() ?? null,
        assignee,
        mentions: mentionAuthors,
        reactions: summarizeDocReactions(normalizeDocReactions(row.reactions), userId),
        read: docReadAtOf(row, userId) !== null,
        ...(orphaned === undefined ? {} : { orphaned }),
      };
    };
    const visibleRoots = canComment(doc) ? roots : roots.filter((row) => !isInteriorAnchor(row.anchor));
    if (structured) {
      return c.json({
        canComment: canComment(doc),
        comments: visibleRoots.map((row) => {
          const root = serialize(row) as ReturnType<typeof serialize> & { read?: boolean };
          const replies = rows.filter((reply) => reply.parentId === row.id).map(serialize) as Array<
            ReturnType<typeof serialize> & { read?: boolean }
          >;
          const unread = root.read !== true || replies.some((reply) => reply.read !== true);
          return {
            ...root,
            tabId: effectiveTabs.get(row.id) ?? effectiveTabOfRoot(row, structuredDraftsById),
            unread,
            replies,
          };
        }),
      } satisfies CommentListResponse);
    }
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
  app.get("/api/artifacts/:id/comments/participants", async (c) => {
    const result = await gate(c, db);
    if (result instanceof Response) return result;
    const { doc } = result;
    const users = await readArtifactCommentParticipants(db, doc.id, doc.ownerId);
    return c.json({ users });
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
      if (!acceptsComments(doc.kind)) return c.json({ error: "wrong_kind" }, 409);
      const loaded = await prepare({ doc, userId: access.userId });
      if (loaded instanceof Response) return loaded;
      prepared = loaded;
    }
    try {
      return await db.transaction(async (tx) => {
        const doc = await commentDocument(tx, access.userId, access.id, "shared", true);
        const result = doc
          ? acceptsComments(doc.kind)
            ? { doc, userId: access.userId }
            : c.json({ error: "wrong_kind" }, 409)
          : c.json({ error: "not_found" }, 404);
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
    expectedSeq: number | undefined;
    anchor: AnyCommentAnchor | null;
    revisionBeforeId: string | null;
    loadedScene: Scene | SceneV2 | null;
    mentionIds: string[];
    assigneeId: string | null;
  };
  app.post("/api/artifacts/:id/comments", (c) =>
    mutate<PreparedComment>(
      c,
      async (client, { doc, userId }, prepared) => {
        if (!canComment(doc)) return c.json({ error: "forbidden" }, 403);
        const { commentBody, parentId, requestedTab, anchorTabId, expectedRevisionId, expectedSeq, anchor } = prepared;
        if (parentId !== null) {
          const parent = await findComment(client, doc.id, parentId);
          if (!parent) return c.json({ error: "comment_not_found" }, 404);
          if (parent.parentId !== null) return c.json({ error: "nested_reply" }, 400);
          const inserted = await insertComment(client, {
            artifactId: doc.id,
            authorId: userId,
            parentId,
            anchor: null,
            tabId: null,
            revisionId: null,
            body: commentBody,
            mentions: prepared.mentionIds,
            reactions: [],
            readBy: [],
          });
          const replyRecipients = [
            ...new Set(
              [parent.authorId, parent.assigneeId].filter(
                (entry): entry is string => typeof entry === "string" && entry.length > 0,
              ),
            ),
          ];
          await recordDocNotifications(
            client,
            commentNotificationDrafts({
              artifactId: doc.id,
              actorId: userId,
              surface: "web",
              rootCommentId: parent.id,
              commentId: inserted.id,
              mentionIds: prepared.mentionIds,
              replyRecipientIds: replyRecipients,
            }),
          );
          return c.json({ id: inserted.id } satisfies CommentMutationResponse, 201);
        }
        if (anchor?.kind === "doc") {
          const tabId = requestedTab ?? MAIN_TAB_ID;
          const draft = await readDocCommentDraftRow(client, doc.id, tabId, true);
          if (draft === null) return c.json({ error: "no_current_revision" }, 409);
          if (draft.formatVersion !== 2)
            return c.json(
              { error: "version_mismatch", expectedFormatVersion: 2, actualFormatVersion: draft.formatVersion },
              409,
            );
          const state = docDraftStateOf(draft);
          if (state === null)
            return c.json({ error: "version_mismatch", formatVersion: 2, reason: "anchor_version_incompatible" }, 409);
          if (expectedSeq !== undefined && expectedSeq !== draft.seq)
            return c.json({ error: "revision_conflict" }, 409);
          const validation = validateDocCommentAnchor(state, { ...anchor, tabId });
          if (!validation.ok) return anchorFailure(c, validation.reason);
          const revision = await currentRevision(client, doc.id);
          const inserted = await insertComment(client, {
            artifactId: doc.id,
            authorId: userId,
            parentId: null,
            anchor: validation.value,
            tabId: storedCommentTab(requestedTab),
            revisionId: revision?.id ?? null,
            body: commentBody,
            assigneeId: prepared.assigneeId,
            mentions: prepared.mentionIds,
            reactions: [],
            readBy: [],
          });
          const added = await addDocCommentAnchor(client, doc.id, tabId, inserted.id, validation.value);
          if (!added) return c.json({ error: "invalid_anchor" }, 400);
          await recordDocNotifications(
            client,
            commentNotificationDrafts({
              artifactId: doc.id,
              actorId: userId,
              surface: "web",
              rootCommentId: inserted.id,
              commentId: inserted.id,
              mentionIds: prepared.mentionIds,
              assigneeId: prepared.assigneeId,
            }),
          );
          return c.json({ id: inserted.id } satisfies CommentMutationResponse, 201);
        }
        const revision = await currentRevision(client, doc.id);
        if (!revision) return c.json({ error: "no_current_revision" }, 409);
        if (anchor !== null) {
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
          assigneeId: parentId === null ? prepared.assigneeId : null,
          mentions: prepared.mentionIds,
          reactions: [],
          readBy: [],
        });
        await recordDocNotifications(
          client,
          commentNotificationDrafts({
            artifactId: doc.id,
            actorId: userId,
            surface: "web",
            rootCommentId: inserted.id,
            commentId: inserted.id,
            mentionIds: prepared.mentionIds,
            assigneeId: parentId === null ? prepared.assigneeId : null,
          }),
        );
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
          expectedSeq?: unknown;
          mentionIds?: unknown;
          assigneeId?: unknown;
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
        const rawMentionIds = body.mentionIds;
        if (
          rawMentionIds !== undefined &&
          (!Array.isArray(rawMentionIds) ||
            rawMentionIds.some((entry) => typeof entry !== "string" || entry.length === 0))
        )
          return c.json({ error: "invalid_mentions" }, 400);
        const explicitMentions = rawMentionIds === undefined ? [] : (rawMentionIds as string[]);
        const mergedMentions = [...new Set([...explicitMentions, ...mentionIdsOfCommentBody(commentBody)])].sort();
        const mentionIds = await activeMentionIds(db, mergedMentions);
        if (mentionIds === null) return c.json({ error: "unknown_mention" }, 400);
        const rawAssignee = body.assigneeId;
        let assigneeId: string | null = null;
        if (rawAssignee !== undefined && rawAssignee !== null) {
          if (typeof rawAssignee !== "string" || rawAssignee.length === 0)
            return c.json({ error: "unknown_assignee" }, 400);
          const resolvedAssignee = await activeMentionIds(db, [rawAssignee]);
          if (resolvedAssignee === null) return c.json({ error: "unknown_assignee" }, 400);
          if (parentId !== null) return c.json({ error: "reply_assignee_refused" }, 400);
          assigneeId = rawAssignee;
        }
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
        const anchorIsDoc = anchor?.kind === "doc";
        const revisionBefore = anchor === null || anchorIsDoc ? null : ((await currentRevision(db, doc.id)) ?? null);
        let loadedScene: Scene | SceneV2 | null = null;
        if (
          anchor !== null &&
          !anchorIsDoc &&
          (isSceneAnchor(anchor) || isArtboardAnchor(anchor) || isInteriorAnchor(anchor))
        ) {
          loadedScene = await currentScene(doc.id);
        }
        const expectedSeqRaw = body.expectedSeq;
        if (
          expectedSeqRaw !== undefined &&
          (typeof expectedSeqRaw !== "number" || !Number.isSafeInteger(expectedSeqRaw) || expectedSeqRaw < 0)
        )
          return c.json({ error: "invalid_expected_seq" }, 400);
        return {
          commentBody,
          parentId,
          requestedTab,
          anchorTabId,
          expectedRevisionId: typeof body.expectedRevisionId === "string" ? body.expectedRevisionId.trim() : "",
          expectedSeq: expectedSeqRaw === undefined ? undefined : (expectedSeqRaw as number),
          anchor,
          revisionBeforeId: revisionBefore?.id ?? null,
          loadedScene,
          mentionIds,
          assigneeId,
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
        await keepOwnRead(client, row, userId);
        if (isDocAnchor(row.anchor)) await setDocCommentAnchorResolved(client, doc.id, id, operation === "resolve");
        return c.json({ id } satisfies CommentMutationResponse);
      }),
    );
  }
  app.patch("/api/artifacts/:id/comments/:commentId", (c) =>
    mutate<{ body: string; mentionIds: string[] }>(
      c,
      async (client, { doc, userId }, prepared) => {
        const id = c.req.param("commentId");
        const row = await findComment(client, doc.id, id);
        if (!row) return c.json({ error: "comment_not_found" }, 404);
        if (row.authorId !== userId) return c.json({ error: "forbidden" }, 403);
        await updateCommentBody(client, id, prepared.body, prepared.mentionIds);
        await recordDocNotifications(
          client,
          commentNotificationDrafts({
            artifactId: doc.id,
            actorId: userId,
            surface: "web",
            rootCommentId: row.parentId ?? row.id,
            commentId: row.id,
            mentionIds: prepared.mentionIds,
          }),
        );
        return c.json({ id } satisfies CommentMutationResponse);
      },
      async ({ doc }) => {
        if (!canComment(doc)) return c.json({ error: "forbidden" }, 403);
        const body = (await c.req.json().catch(() => null)) as { body?: unknown } | null;
        if (body === null || typeof body.body !== "string" || !body.body.trim())
          return c.json({ error: "body_required" }, 400);
        if (Array.from(body.body).length > MAX_COMMENT_BODY) return c.json({ error: "too_large" }, 413);
        const mentionIds = await activeMentionIds(db, mentionIdsOfCommentBody(body.body));
        if (mentionIds === null) return c.json({ error: "unknown_mention" }, 400);
        return { body: body.body, mentionIds };
      },
    ),
  );
  app.post("/api/artifacts/:id/comments/:commentId/assign", (c) =>
    mutate<{ assigneeId: string | null }>(
      c,
      async (client, { doc, userId }, prepared) => {
        if (!canComment(doc)) return c.json({ error: "forbidden" }, 403);
        const id = c.req.param("commentId");
        const row = await findComment(client, doc.id, id);
        if (!row) return c.json({ error: "comment_not_found" }, 404);
        if (row.parentId !== null) return c.json({ error: "root_required" }, 400);
        if (prepared.assigneeId !== null) {
          const resolved = await activeMentionIds(client, [prepared.assigneeId]);
          if (resolved === null) return c.json({ error: "unknown_assignee" }, 400);
        }
        await setCommentAssignee(client, id, prepared.assigneeId);
        await keepOwnRead(client, row, userId);
        await recordDocNotifications(
          client,
          commentNotificationDrafts({
            artifactId: doc.id,
            actorId: userId,
            surface: "web",
            rootCommentId: id,
            commentId: id,
            assigneeId: prepared.assigneeId,
          }),
        );
        return c.json({ id } satisfies CommentMutationResponse);
      },
      async ({ doc }) => {
        if (!canComment(doc)) return c.json({ error: "forbidden" }, 403);
        const body = (await c.req.json().catch(() => null)) as { assigneeId?: unknown } | null;
        if (body === null || !("assigneeId" in body)) return c.json({ error: "invalid_assignee" }, 400);
        const raw = body.assigneeId;
        if (raw === null) return { assigneeId: null };
        if (typeof raw !== "string" || raw.length === 0) return c.json({ error: "invalid_assignee" }, 400);
        return { assigneeId: raw };
      },
    ),
  );
  app.post("/api/artifacts/:id/comments/:commentId/reactions", (c) =>
    mutate<{ emoji: string }>(
      c,
      async (client, { doc, userId }, prepared) => {
        if (!canComment(doc)) return c.json({ error: "forbidden" }, 403);
        const id = c.req.param("commentId");
        const row = await findComment(client, doc.id, id);
        if (!row) return c.json({ error: "comment_not_found" }, 404);
        const current = normalizeDocReactions(row.reactions);
        const next = toggleDocReaction(current, { emoji: prepared.emoji, userId });
        await setCommentReactions(client, id, next);
        await keepOwnRead(client, row, userId);
        return c.json({
          id,
          reactions: summarizeDocReactions(next, userId),
        });
      },
      async ({ doc }) => {
        if (!canComment(doc)) return c.json({ error: "forbidden" }, 403);
        const body = (await c.req.json().catch(() => null)) as { emoji?: unknown } | null;
        const emoji = normalizeReactionEmoji(body?.emoji);
        if (emoji === null) return c.json({ error: "invalid_emoji" }, 400);
        return { emoji };
      },
    ),
  );
  app.post("/api/artifacts/:id/comments/:commentId/read", (c) =>
    mutate(c, async (client, { doc, userId }) => {
      if (!canComment(doc)) return c.json({ error: "forbidden" }, 403);
      const id = c.req.param("commentId");
      const row = await findComment(client, doc.id, id);
      if (!row) return c.json({ error: "comment_not_found" }, 404);
      const readAt = (await databaseNow(client)).toISOString();
      const targets =
        row.parentId === null
          ? [...(await listComments(client, doc.id))].filter(
              (entry) => entry.id === row.id || entry.parentId === row.id,
            )
          : [row];
      for (const target of targets) {
        const receipts = normalizeDocReadReceipts(target.readBy);
        await setCommentReadBy(
          client,
          target.id,
          markDocCommentRead(receipts, { userId, readAt }) as DocCommentReadReceipt[],
        );
      }
      return c.json({ id } satisfies CommentMutationResponse);
    }),
  );
  app.post("/api/artifacts/:id/comments/:commentId/relink", (c) =>
    mutate<{ anchor: DocCommentAnchor }>(
      c,
      async (client, { doc, userId }, prepared) => {
        if (!canComment(doc)) return c.json({ error: "forbidden" }, 403);
        const id = c.req.param("commentId");
        const row = await findComment(client, doc.id, id);
        if (!row) return c.json({ error: "comment_not_found" }, 404);
        if (row.parentId !== null) return c.json({ error: "root_required" }, 400);
        const anchor = prepared.anchor;
        const draft = await readDocCommentDraftRow(client, doc.id, anchor.tabId, true);
        if (draft === null) return c.json({ error: "unknown_tab" }, 400);
        if (draft.formatVersion !== 2)
          return c.json(
            { error: "version_mismatch", expectedFormatVersion: 2, actualFormatVersion: draft.formatVersion },
            409,
          );
        const state = docDraftStateOf(draft);
        if (state === null)
          return c.json({ error: "version_mismatch", formatVersion: 2, reason: "anchor_version_incompatible" }, 409);
        const validation = validateDocCommentAnchor(state, anchor);
        if (!validation.ok) return anchorFailure(c, validation.reason);
        await removeDocCommentAnchor(client, doc.id, id);
        const added = await addDocCommentAnchor(
          client,
          doc.id,
          anchor.tabId,
          id,
          validation.value,
          row.resolvedAt !== null,
        );
        if (!added) return c.json({ error: "invalid_anchor" }, 400);
        await setCommentAnchorAndTab(client, id, validation.value, storedCommentTab(anchor.tabId));
        await keepOwnRead(client, row, userId);
        return c.json({ id } satisfies CommentMutationResponse);
      },
      async ({ doc }) => {
        if (!canComment(doc)) return c.json({ error: "forbidden" }, 403);
        const body = (await c.req.json().catch(() => null)) as { anchor?: unknown } | null;
        const parsed = commentAnchorSchema.safeParse(body?.anchor);
        if (!parsed.success || parsed.data.kind !== "doc") return c.json({ error: "invalid_anchor" }, 400);
        return { anchor: parsed.data };
      },
    ),
  );
  app.delete("/api/artifacts/:id/comments/:commentId", (c) =>
    mutate(c, async (client, { doc, userId }) => {
      const id = c.req.param("commentId");
      const row = await findComment(client, doc.id, id);
      if (!row) return c.json({ error: "comment_not_found" }, 404);
      if (!artifactPermissions(doc.access).deleteAny && row.authorId !== userId)
        return c.json({ error: "forbidden" }, 403);
      if (isDocAnchor(row.anchor)) await removeDocCommentAnchor(client, doc.id, id);
      await deleteComment(client, id);
      return c.json({ id } satisfies CommentMutationResponse);
    }),
  );
  return app;
}
