import {
  type McpBackend,
  type McpCaps,
  type McpChunkListing,
  type McpCommentRow,
  type McpDocCommentAddInput,
  type McpDocumentDraft,
  type McpDocExportSource,
  type McpDraftVersion,
  type McpExecutor,
  type McpDocumentTab,
  type McpDocumentTabCreateInput,
  type McpDocumentTabDeleteInput,
  type McpDocumentTabRenameInput,
  type McpDocumentTabReorderInput,
  type McpResult,
  type McpUploadRow,
  McpRollback,
} from "@artiflow/mcp-server/ports";
import { eq } from "drizzle-orm";
import { acceptsComments, acceptsTextOperations } from "@artiflow/domain/kinds";
import { anchorKindAllowed } from "@artiflow/domain/comment-anchors";
import { storedCommentTab } from "@artiflow/domain/comment-tabs";
import { artifactPermissions } from "@artiflow/domain/comment-permissions";
import { mentionIdsOfCommentBody, validateDocCommentAnchor } from "@artiflow/domain/doc-comments";
import {
  commentDocument,
  currentRevision,
  readCommentUsers,
  readDocCommentDraftRow,
  selectReadRevision,
  findComment,
  insertComment,
  listComments,
  setCommentResolved,
} from "../adapters/postgres/comments-repo.ts";
import { artifacts } from "../adapters/postgres/db/artifact-schema.ts";
import { commitUpload, writeArtifact } from "../application/commit-flow.ts";
import { revisionRow } from "../application/revisions.ts";
import { createDocArtifact, initialDocStateForTitle } from "../application/documents/doc-create.ts";
import { importDocument } from "@artiflow/domain/document-import";
import { getCurrentState, renameArtifact, setRevisionCas } from "../application/commits.ts";
import { drizzleDocumentStore } from "../adapters/postgres/documents-store.ts";
import {
  createTab,
  deleteTab,
  isTabId,
  MAIN_TAB_ID,
  openDraft,
  renameTab,
  reorderTabs,
  type TabRecord,
} from "../application/documents/service.ts";
import { addDocCommentAnchor, docDraftStateOf } from "../application/comments/doc-comment-support.ts";
import { publishDocDrafts } from "../application/documents/doc-publish.ts";
import { renderDocMarkdown } from "@artiflow/domain/doc-export";
import { validateDocState, type DocState } from "@artiflow/domain/doc";
import { readRevisionBytes as decodeDocRevisionBytes } from "@artiflow/domain/doc-readers";
import { postgresDocStore } from "../adapters/postgres/doc-store.ts";
import { createDocReadPort } from "../application/documents/doc-tool-transport.ts";
import { createUpload, getUpload, listChunks, putChunk } from "../application/staging.ts";
import {
  generationSessionView,
  type GenerationDocSupport,
  type GenerationSessionView,
  readGeneration,
  startGeneration,
  updateGeneration,
  type GenerationPorts,
} from "../application/generation/service.ts";
import { drizzleGenerationStore } from "../adapters/postgres/generation-store.ts";
import { drizzleGenerationArtifacts } from "../adapters/postgres/generation-service.ts";
import { drizzleEditAnnouncementStore } from "../adapters/postgres/announcement-store.ts";
import {
  commentNotificationDrafts,
  createDocGenerationNotifier,
  recordDocNotifications,
} from "../application/notifications/notifications.ts";
import { announceArtifactEdit, announcementViewOf } from "../application/generation/announcement.ts";
import { artifactCapsOf } from "../adapters/postgres/artifact-caps.ts";
import { revisionBytesOf } from "../adapters/postgres/revision-bytes.ts";
import { sceneUseCaseOf } from "../adapters/postgres/scene-use-case.ts";
import { type ArtifactStore } from "../application/storage/artifact-store.ts";
import type { AppDb, AppTx, Database } from "../adapters/postgres/db/client.ts";

export function createMcpBackend(
  database: Database,
  artifactStore: ArtifactStore,
  caps?: Partial<McpCaps>,
  options: {
    docGeneration?: GenerationDocSupport;
    onArtifactTitleRenamed?: (artifactId: string, title: string) => void;
  } = {},
): McpBackend {
  const resolvedCaps: McpCaps = artifactCapsOf(caps);
  const db = database.db;
  const documents = drizzleDocumentStore(database);
  const docRead = createDocReadPort({
    store: postgresDocStore(database),
    documents,
    surface: "mcp",
  });
  const generationStore = drizzleGenerationStore(database);
  const announcementStore = drizzleEditAnnouncementStore(database);
  const generationPorts: GenerationPorts = {
    store: generationStore,
    documents,
    artifactStore,
    artifacts: drizzleGenerationArtifacts(database, artifactStore),
    announcements: announcementStore,
    notifyInterruption: createDocGenerationNotifier(db),
    ...(options.docGeneration === undefined ? {} : { doc: options.docGeneration }),
  };
  const scene = sceneUseCaseOf(database, artifactStore);
  const readRevisionBytes = revisionBytesOf(database, artifactStore);
  const executorOf = (executor: McpExecutor): AppDb | AppTx => (executor ?? db) as AppDb;
  const versionOf = async (
    artifactId: string,
    tabId: string | undefined,
    publishedSeq: number,
  ): Promise<{ publishedSeq: number; revisionId: string | null }> => {
    const tabs = (await documents.readTabs?.(artifactId)) ?? [];
    const tab = tabs.find((candidate) => candidate.tabId === (tabId ?? MAIN_TAB_ID));
    return { publishedSeq, revisionId: tab?.currentRevisionId ?? null };
  };
  const readTabDocState = async (
    artifactId: string,
    tabId: string,
    tab: TabRecord | null,
  ): Promise<DocState | null> => {
    const draft = await documents.readDraft(artifactId, tabId).catch(() => null);
    if (draft !== null) {
      if (draft.formatVersion !== 2) return null;
      const validated = validateDocState(draft.state, { tabId });
      return validated.ok ? validated.value : null;
    }
    let revisionId = tab?.currentRevisionId ?? null;
    if (revisionId === null && tabId === MAIN_TAB_ID) {
      const artifact = await documents.readArtifact(artifactId);
      revisionId = artifact?.currentRevisionId ?? null;
    }
    if (revisionId === null) return null;
    const revision = await revisionRow(db, artifactId, revisionId);
    if (revision === undefined || revision.formatVersion !== 2) return null;
    const read = await artifactStore.getRevision(revision.storageKey, revision.sha256);
    if (!read.ok) return null;
    const decoded = decodeDocRevisionBytes(read.value.bytes, 2, { tabId });
    if (!decoded.ok) return null;
    const validated = validateDocState(decoded.value, { tabId });
    return validated.ok ? validated.value : null;
  };
  const ownedState = async (ownerId: string, artifactId: string) => {
    const state = await getCurrentState(db, artifactId, ownerId);
    if (!state.ok) return { ok: false as const, kind: state.kind, reason: state.reason };
    if (state.value.deletedAt) return { ok: false as const, kind: "gone", reason: "artifact_deleted" };
    return { ok: true as const, value: state.value };
  };
  const documentOf = async (ownerId: string, artifactId: string): Promise<McpResult<{ kind: string }>> => {
    const state = await ownedState(ownerId, artifactId);
    if (!state.ok) return state;
    if (!acceptsTextOperations(state.value.kind))
      return {
        ok: false,
        kind: "wrong_kind",
        reason: "artifact_is_not_a_document",
        artifactKind: state.value.kind,
      };
    return { ok: true, value: { kind: state.value.kind } };
  };
  const generationFailureResult = <T>(failure: {
    kind: string;
    reason: string;
    retryable?: boolean;
    currentSeq?: number;
    currentProgressSeq?: number;
    reservationId?: string;
    unavailable?: readonly { reservationId: string; reason: string }[];
    status?: string;
    opIndex?: number;
    projection?: unknown;
    generation?: unknown;
    remaining?: readonly string[];
    replayed?: boolean;
  }): McpResult<T> => ({
    ok: false,
    kind: failure.kind,
    reason: failure.reason,
    ...(failure.retryable === undefined ? {} : { retryable: failure.retryable }),
    ...(failure.currentSeq === undefined ? {} : { currentSeq: failure.currentSeq }),
    ...(failure.currentProgressSeq === undefined ? {} : { currentProgressSeq: failure.currentProgressSeq }),
    ...(failure.reservationId === undefined ? {} : { reservationId: failure.reservationId }),
    ...(failure.unavailable === undefined ? {} : { unavailable: failure.unavailable }),
    ...(failure.status === undefined ? {} : { status: failure.status }),
    ...(failure.opIndex === undefined ? {} : { opIndex: failure.opIndex }),
    ...(failure.projection === undefined ? {} : { projection: failure.projection }),
    ...(failure.generation === undefined ? {} : { generation: failure.generation }),
    ...(failure.remaining === undefined ? {} : { remaining: failure.remaining }),
    ...(failure.replayed === undefined ? {} : { replayed: failure.replayed }),
  });
  const mcpReservation = (reservation: {
    id: string;
    label: string;
    state: "pending" | "completed" | "withdrawn";
    placement?: { pageId?: string; x: number; y: number; w: number; h: number };
    type?: string;
    level?: number;
    guard?: string;
  }) => ({
    id: reservation.id,
    label: reservation.label,
    state: reservation.state,
    ...(reservation.placement === undefined ? {} : { placement: { ...reservation.placement } }),
    ...(reservation.type === undefined ? {} : { type: reservation.type }),
    ...(reservation.level === undefined ? {} : { level: reservation.level }),
    ...(reservation.guard === undefined ? {} : { guard: reservation.guard }),
  });
  const mcpGenerationView = (view: GenerationSessionView) => ({
    ...view,
    currentIntent:
      view.currentIntent === null
        ? null
        : {
            label: view.currentIntent.label,
            ...(view.currentIntent.reservationId === undefined
              ? {}
              : { reservationId: view.currentIntent.reservationId }),
          },
    reservations: view.reservations.map(mcpReservation),
  });
  const generationTargetOf = (input: {
    sessionId?: string;
    artifactId?: string;
    tabId?: string;
  }):
    | { ok: true; target: { sessionId: string } | { artifactId: string; tabId?: string } }
    | { ok: false; failure: McpResult<never> } => {
    const hasSession = input.sessionId !== undefined && input.sessionId.length > 0;
    const hasArtifact = input.artifactId !== undefined && input.artifactId.length > 0;
    if (hasSession && hasArtifact)
      return {
        ok: false,
        failure: generationFailureResult({
          kind: "validation",
          reason: "generation_target_ambiguous",
        }),
      };
    if (hasSession) return { ok: true, target: { sessionId: input.sessionId as string } };
    if (hasArtifact)
      return {
        ok: true,
        target: {
          artifactId: input.artifactId as string,
          ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
        },
      };
    return {
      ok: false,
      failure: generationFailureResult({ kind: "validation", reason: "generation_target_required" }),
    };
  };
  const tabValue = (tab: TabRecord): McpDocumentTab => ({
    tabId: tab.tabId,
    name: tab.name,
    position: tab.position,
    publishedSeq: tab.publishedSeq,
    currentRevisionId: tab.currentRevisionId,
  });
  return {
    caps: resolvedCaps,
    createUpload: (input) => createUpload(db, input),
    putChunk: (input) => putChunk(db, input),
    getUpload: (uploadId, ownerId) => getUpload(db, uploadId, ownerId) as Promise<McpResult<McpUploadRow>>,
    listChunks: (uploadId, ownerId) => listChunks(db, uploadId, ownerId) as Promise<McpResult<McpChunkListing>>,
    commitUpload: (input) => commitUpload({ database, artifactStore, ...input }),
    writeArtifact: (input) => writeArtifact({ database, artifactStore, ...input }),
    putRevisionBytes: (input) => artifactStore.putRevision(input.bytes, input.sha256),
    getRevisionBytes: (input) => readRevisionBytes(input),
    getStagingChunk: async (sha256) => {
      const chunk = await artifactStore.getStagingChunk(sha256);
      return chunk.ok ? chunk.value.bytes : undefined;
    },
    putStagingChunk: async (sha256, bytes) => (await artifactStore.putStagingChunk(sha256, bytes)).ok,
    getCurrentState: (artifactId, ownerId) => getCurrentState(db, artifactId, ownerId),
    renameArtifact: async (input) => {
      const result = await renameArtifact(db, input);
      if (result.ok) options.onArtifactTitleRenamed?.(result.value.artifactId, result.value.title);
      return result;
    },
    setRevisionCas: (input) => setRevisionCas(db, input),
    selectReadRevision: async (executor, ownerId, artifactId, revisionId) =>
      (await selectReadRevision(executorOf(executor), ownerId, artifactId, revisionId)) ?? null,
    commentDocument: async (executor, userId, artifactId, access, lock) =>
      (await commentDocument(executorOf(executor), userId, artifactId, access as "owner" | "shared", lock)) ?? null,
    findComment: async (executor, artifactId, commentId) => {
      const row = await findComment(executorOf(executor), artifactId, commentId);
      return row === undefined ? null : { ...row, authorName: null, authorImage: null };
    },
    insertComment: (executor, input) => insertComment(executorOf(executor), input),
    docCommentAdd: async (input: McpDocCommentAddInput): Promise<McpResult<{ id: string }>> => {
      const activeMentionIds = async (query: AppDb | AppTx, ids: readonly string[]): Promise<string[] | null> => {
        const unique = [...new Set(ids)].sort();
        if (unique.length === 0) return [];
        const users = await readCommentUsers(query, unique);
        if (users.length !== unique.length) return null;
        if (users.some((entry) => entry.status !== "active" || entry.banned === true)) return null;
        return unique;
      };
      const run = async (tx: AppTx): Promise<McpResult<{ id: string }>> => {
        const doc = await commentDocument(tx, input.userId, input.artifactId, "shared", true);
        if (!doc) return { ok: false, kind: "not_found", reason: "artifact_not_visible_to_caller" };
        if (doc.deletedAt) return { ok: false, kind: "gone", reason: "artifact_deleted" };
        if (!acceptsComments(doc.kind)) return { ok: false, kind: "wrong_kind", reason: "artifact_kind_not_supported" };
        if (!anchorKindAllowed(doc.kind, "doc"))
          return { ok: false, kind: "unsupported_anchor_kind", reason: "unsupported_anchor_kind" };
        if (!artifactPermissions(doc.access).comment)
          return { ok: false, kind: "forbidden", reason: "comment_not_allowed" };
        const tabId = input.tabId ?? MAIN_TAB_ID;
        if (!isTabId(tabId)) return { ok: false, kind: "unknown_tab", reason: "unknown_tab", tabId };
        if (tabId !== MAIN_TAB_ID) {
          const tabs = (await documents.readTabs?.(doc.id)) ?? [];
          if (!tabs.some((tab) => tab.tabId === tabId))
            return { ok: false, kind: "unknown_tab", reason: "unknown_tab", tabId };
        }
        const draft = await readDocCommentDraftRow(tx, doc.id, tabId, true);
        if (draft === null) return { ok: false, kind: "no_current_revision", reason: "no_current_revision" };
        if (draft.formatVersion !== 2)
          return {
            ok: false,
            kind: "version_mismatch",
            reason: "version_mismatch",
            expectedFormatVersion: 2,
            actualFormatVersion: draft.formatVersion,
          };
        const state = docDraftStateOf(draft);
        if (state === null)
          return { ok: false, kind: "version_mismatch", reason: "anchor_version_incompatible", formatVersion: 2 };
        const validation = validateDocCommentAnchor(state, { ...input.anchor, tabId });
        if (!validation.ok) {
          if (validation.reason === "too_large")
            return { ok: false, kind: "too_large", reason: "comment_quote_exceeds_cap" };
          return { ok: false, kind: validation.reason, reason: validation.reason };
        }
        const mentions = await activeMentionIds(tx, mentionIdsOfCommentBody(input.body));
        if (mentions === null) return { ok: false, kind: "unknown_mention", reason: "unknown_mention" };
        const revision = await currentRevision(tx, doc.id);
        const stored = storedCommentTab(input.tabId);
        const inserted = await insertComment(tx, {
          artifactId: doc.id,
          authorId: input.userId,
          parentId: null,
          anchor: validation.value,
          tabId: stored,
          revisionId: revision?.id ?? null,
          body: input.body,
          mentions,
          reactions: [],
          readBy: [],
        });
        const added = await addDocCommentAnchor(tx, doc.id, tabId, inserted.id, validation.value);
        if (!added)
          throw new McpRollback<McpResult<{ id: string }>>({
            ok: false,
            kind: "invalid_anchor",
            reason: "invalid_anchor",
          });
        await recordDocNotifications(
          tx,
          commentNotificationDrafts({
            artifactId: doc.id,
            actorId: input.userId,
            surface: input.surface,
            rootCommentId: inserted.id,
            commentId: inserted.id,
            mentionIds: mentions,
          }),
        );
        return { ok: true, value: { id: inserted.id } };
      };
      try {
        return await db.transaction(run);
      } catch (error) {
        if (error instanceof McpRollback) return error.carried as McpResult<{ id: string }>;
        throw error;
      }
    },
    listComments: (executor, artifactId, includeAuthors) =>
      listComments(executorOf(executor), artifactId, includeAuthors).then((rows) => rows as McpCommentRow[]),
    setCommentResolved: (executor, commentId, resolved, resolvedBy) =>
      setCommentResolved(executorOf(executor), commentId, resolved, resolvedBy),
    currentRevision: async (executor, artifactId, requireMatching) =>
      (await currentRevision(executorOf(executor), artifactId, requireMatching)) ?? null,
    commentTransaction: async (run) => {
      try {
        return await db.transaction(async (tx) => run(tx));
      } catch (error) {
        if (error instanceof McpRollback) return error.carried;
        throw error;
      }
    },
    docCreate: async (input) => {
      let state = input.state;
      if (state === undefined && input.markdown !== undefined) {
        const format = input.format ?? (input.filename === undefined ? "markdown" : undefined);
        const imported = importDocument({
          text: input.markdown,
          ...(format === undefined ? {} : { format }),
          ...(input.filename === undefined ? {} : { filename: input.filename }),
        });
        if (!imported.ok) return { ok: false, kind: "validation", reason: imported.error.reason };
        state = imported.value.state;
      }
      const created = await createDocArtifact({
        database,
        artifactStore,
        ownerId: input.ownerId,
        title: input.title,
        ...(state === undefined ? { state: initialDocStateForTitle(input.title) } : { state }),
        ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
      });
      if (!created.ok) return { ok: false, kind: created.kind, reason: created.reason };
      return { ok: true, value: created.value };
    },
    docRead: (input) => docRead(input),
    documentDraft: async (
      ownerId: string,
      artifactId: string,
      tabId?: string,
    ): Promise<McpResult<McpDocumentDraft>> => {
      const draft = await scene.readDraft(ownerId, artifactId, tabId);
      if (!draft.ok) return { ok: false, kind: draft.kind, reason: draft.reason };
      return {
        ok: true,
        value: {
          artifactId,
          kind: draft.value.kind,
          seq: draft.value.seq,
          text: draft.value.text,
          ...(await versionOf(artifactId, tabId, draft.value.publishedSeq)),
        },
      };
    },
    documentVersion: async (
      ownerId: string,
      artifactId: string,
      tabId?: string,
    ): Promise<McpResult<McpDraftVersion>> => {
      const state = await ownedState(ownerId, artifactId);
      if (!state.ok) return state;
      const artifact = await documents.readArtifact(artifactId);
      if (artifact === null) return { ok: false, kind: "not_found", reason: "artifact_not_found" };
      const tabs = (await documents.readTabs?.(artifactId)) ?? [];
      const tab = tabs.find((candidate) => candidate.tabId === (tabId ?? MAIN_TAB_ID));
      const draft = await documents.readDraft(artifactId, tabId);
      const publishedSeq = tab?.publishedSeq ?? artifact.publishedSeq;
      return {
        ok: true,
        value: {
          draftSeq: draft?.seq ?? publishedSeq,
          publishedSeq,
          revisionId: tab?.currentRevisionId ?? artifact.currentRevisionId,
        },
      };
    },
    docExportSource: async (
      ownerId: string,
      artifactId: string,
      tabId?: string,
    ): Promise<McpResult<McpDocExportSource>> => {
      const described = await documentOf(ownerId, artifactId);
      if (!described.ok) return described;
      const titled = (
        await db.select({ title: artifacts.title }).from(artifacts).where(eq(artifacts.id, artifactId)).limit(1)
      )[0];
      if (!titled) return { ok: false, kind: "not_found", reason: "artifact_not_visible_to_owner" };
      const opened = await openDraft({ store: documents, artifactStore, artifactId, tabId });
      if (!opened.ok)
        return {
          ok: false,
          kind: opened.kind,
          reason: opened.reason,
          ...(opened.formatVersion === undefined ? {} : { formatVersion: opened.formatVersion }),
          ...(opened.expectedFormatVersion === undefined
            ? {}
            : { expectedFormatVersion: opened.expectedFormatVersion }),
          ...(opened.actualFormatVersion === undefined ? {} : { actualFormatVersion: opened.actualFormatVersion }),
        };
      if (!("doc" in opened.value))
        return {
          ok: false,
          kind: "validation",
          reason: "version_mismatch",
          expectedFormatVersion: 2,
          actualFormatVersion: opened.value.formatVersion,
        };
      const selectedTabId = tabId ?? MAIN_TAB_ID;
      const listedTabs = (await documents.readTabs?.(artifactId)) ?? [];
      const tabIds: string[] = [];
      for (const entry of listedTabs) if (!tabIds.includes(entry.tabId)) tabIds.push(entry.tabId);
      if (!tabIds.includes(MAIN_TAB_ID)) tabIds.unshift(MAIN_TAB_ID);
      if (!tabIds.includes(selectedTabId)) tabIds.push(selectedTabId);
      const states = new Map<string, DocState>([[selectedTabId, opened.value.doc]]);
      for (const id of tabIds) {
        if (id === selectedTabId) continue;
        const row = listedTabs.find((entry) => entry.tabId === id) ?? null;
        const state = await readTabDocState(artifactId, id, row);
        if (state !== null) states.set(id, state);
      }
      const tabs = tabIds
        .filter((id) => states.has(id))
        .map((id) => ({ tabId: id, state: states.get(id) as DocState }));
      const allowedTabIds = tabs.map((entry) => entry.tabId);
      return {
        ok: true,
        value: {
          artifactId,
          title: titled.title ?? null,
          kind: described.value.kind,
          seq: opened.value.seq,
          text: renderDocMarkdown(opened.value.doc, { tabId: selectedTabId, tabs, allowedTabIds }),
          formatVersion: 2,
          doc: opened.value.doc,
          tabs,
          allowedTabIds,
        },
      };
    },
    documentPublish: async (ownerId: string, artifactId: string, tabId?: string) => {
      const described = await documentOf(ownerId, artifactId);
      if (!described.ok) return described;
      const draft = await documents.readDraft(artifactId, tabId);
      if (draft === null) return { ok: false, kind: "nothing_to_publish", reason: "no_pending_operations" };
      if (draft.formatVersion !== 2)
        return {
          ok: false,
          kind: "validation",
          reason: draft.formatVersion === 1 ? "version_mismatch" : "unsupported_document_version",
          formatVersion: draft.formatVersion,
          ...(draft.formatVersion === 1 ? { expectedFormatVersion: 2, actualFormatVersion: 1 } : {}),
        };
      const published = await publishDocDrafts({
        database,
        artifactStore,
        artifactId,
        tabIds: [tabId ?? MAIN_TAB_ID],
      });
      if (!published.ok) return { ok: false, kind: published.kind, reason: published.reason };
      const tab = published.value.tabs[0];
      if (tab === undefined) return { ok: false, kind: "nothing_to_publish", reason: "no_pending_operations" };
      return {
        ok: true,
        value: {
          artifactId,
          revisionId: tab.revisionId,
          revisionNumber: tab.revisionNumber,
          seqFrom: tab.seqFrom,
          seqTo: tab.seqTo,
        },
      };
    },
    documentTabs: async (ownerId: string, artifactId: string): Promise<McpResult<McpDocumentTab[]>> => {
      const gated = await documentOf(ownerId, artifactId);
      if (!gated.ok) return gated;
      const tabs = (await documents.readTabs?.(artifactId)) ?? [];
      return {
        ok: true,
        value: tabs
          .slice()
          .sort((left, right) => left.position - right.position || left.tabId.localeCompare(right.tabId))
          .map((tab) => ({
            tabId: tab.tabId,
            name: tab.name,
            position: tab.position,
            publishedSeq: tab.publishedSeq,
            currentRevisionId: tab.currentRevisionId,
          })),
      };
    },
    documentTabCreate: async (input: McpDocumentTabCreateInput): Promise<McpResult<McpDocumentTab>> => {
      const gated = await documentOf(input.ownerId, input.artifactId);
      if (!gated.ok) return gated;
      const created = await createTab({
        store: documents,
        artifactId: input.artifactId,
        tabId: input.tabId,
        name: input.name,
        position: input.position,
      });
      if (!created.ok) return { ok: false, kind: created.kind, reason: created.reason };
      return { ok: true, value: tabValue(created.value) };
    },
    documentTabRename: async (input: McpDocumentTabRenameInput): Promise<McpResult<McpDocumentTab>> => {
      const gated = await documentOf(input.ownerId, input.artifactId);
      if (!gated.ok) return gated;
      const renamed = await renameTab({
        store: documents,
        artifactId: input.artifactId,
        tabId: input.tabId,
        name: input.name,
      });
      if (!renamed.ok) return { ok: false, kind: renamed.kind, reason: renamed.reason };
      return { ok: true, value: tabValue(renamed.value) };
    },
    documentTabReorder: async (input: McpDocumentTabReorderInput): Promise<McpResult<McpDocumentTab[]>> => {
      const gated = await documentOf(input.ownerId, input.artifactId);
      if (!gated.ok) return gated;
      const reordered = await reorderTabs({
        store: documents,
        artifactId: input.artifactId,
        tabIds: input.tabIds,
      });
      if (!reordered.ok) return { ok: false, kind: reordered.kind, reason: reordered.reason };
      return { ok: true, value: reordered.value.map(tabValue) };
    },
    documentTabDelete: async (input: McpDocumentTabDeleteInput) => {
      const gated = await documentOf(input.ownerId, input.artifactId);
      if (!gated.ok) return gated;
      const deleted = await deleteTab({
        store: documents,
        artifactStore,
        artifactId: input.artifactId,
        tabId: input.tabId,
      });
      if (!deleted.ok) return { ok: false, kind: deleted.kind, reason: deleted.reason };
      return { ok: true, value: { artifactId: deleted.value.artifactId, tabId: deleted.value.tabId } };
    },
    generationStart: async (input) => {
      const started = await startGeneration(generationPorts, {
        ownerId: input.ownerId,
        idempotencyKey: input.idempotencyKey,
        kind: input.kind ?? "doc",
        title: input.title,
        ...(input.outline === undefined ? {} : { outline: [...input.outline] }),
      });
      if (!started.ok) return generationFailureResult(started);
      const view = await generationSessionView(documents, started.value);
      return { ok: true, value: mcpGenerationView(view) };
    },
    generationGet: async (input) => {
      const target = generationTargetOf(input);
      if (!target.ok) return target.failure;
      const read = await readGeneration(generationPorts, {
        ownerId: input.ownerId,
        target: target.target,
      });
      if (!read.ok) return generationFailureResult(read);
      const view = await generationSessionView(documents, read.value);
      return { ok: true, value: mcpGenerationView(view) };
    },
    generationUpdate: async (input) => {
      const target = generationTargetOf(input);
      if (!target.ok) return target.failure;
      const updated = await updateGeneration(generationPorts, {
        ownerId: input.ownerId,
        target: target.target,
        idempotencyKey: input.idempotencyKey,
        ...(input.scopes === undefined ? {} : { callerScopes: input.scopes }),
        ...(input.expectedProgressSeq === undefined ? {} : { expectedProgressSeq: input.expectedProgressSeq }),
        ...(input.channel === undefined ? {} : { surface: input.channel }),
        mutation: input.mutation,
      });
      if (!updated.ok) return generationFailureResult(updated);
      const view = await generationSessionView(documents, updated.value.snapshot);
      return {
        ok: true,
        value: {
          ...mcpGenerationView(view),
          replayed: updated.value.replayed,
          reservationsAdded: updated.value.reservationsAdded.map(mcpReservation),
          reservationsWithdrawn: [...updated.value.reservationsWithdrawn],
        },
      };
    },
    editAnnounce: async (input) => {
      const state = await ownedState(input.ownerId, input.artifactId);
      if (!state.ok) return { ok: false, kind: state.kind, reason: state.reason };
      const announced = await announceArtifactEdit(
        { announcements: announcementStore, documents, artifactStore },
        {
          ownerId: input.ownerId,
          artifactId: input.artifactId,
          kind: state.value.kind,
          ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
          target: input.target,
        },
      );
      if (!announced.ok) return generationFailureResult(announced);
      return { ok: true, value: announcementViewOf(announced.value) };
    },
    listNotifications: async (input) => {
      const { listDocNotifications } = await import("../application/notifications/notifications.ts");
      return listDocNotifications(db, input.userId, input.limit === undefined ? {} : { limit: input.limit });
    },
    sceneApply: (input) => scene.sceneApply(input),
    artboardStates: (requesterId, refs) => scene.artboardStates(requesterId, refs),
    uploadAsset: (input) => scene.uploadAsset(input),
  };
}
