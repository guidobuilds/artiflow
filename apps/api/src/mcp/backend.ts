import {
  type McpArtboardRef,
  type McpArtboardState,
  type McpAssetStored,
  type McpAssetUploadInput,
  type McpBackend,
  type McpCaps,
  type McpChunkListing,
  type McpCommentRow,
  type McpDocumentApplyInput,
  type McpDocumentCreateInput,
  type McpDocumentBlockRow,
  type McpDocumentDecideInput,
  type McpDocumentDraft,
  type McpDraftVersion,
  type McpDocumentSource,
  type McpDocumentState,
  type McpDocumentSuggestInput,
  type McpDocumentSuggestions,
  type McpDocumentTab,
  type McpDocumentTabCreateInput,
  type McpDocumentTabDeleteInput,
  type McpDocumentTabRenameInput,
  type McpDocumentTabReorderInput,
  type McpExecutor,
  type McpResult,
  type McpSceneApplied,
  type McpSceneApplyInput,
  type McpSuggestionDecided,
  type McpSuggestionRow,
  type McpSuggestionStatus,
  type McpUploadRow,
  McpRollback,
} from "@artiflow/mcp-server/ports";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { acceptsTextOperations, rendersScene } from "@artiflow/domain/kinds";
import {
  commentDocument,
  currentRevision,
  selectReadRevision,
  findComment,
  insertComment,
  listComments,
  setCommentResolved,
} from "../adapters/postgres/comments-repo.ts";
import {
  artifacts,
  artifactRevisions,
  MAX_ARTIFACT_BYTES,
  MAX_CHUNK_BYTES,
  MAX_COMMENT_BODY,
  MAX_COMMENT_QUOTE,
} from "../adapters/postgres/db/artifact-schema.ts";
import {
  getRevisionBytes,
  getStagingChunk,
  newRevisionStorageKey,
  putRevisionBytes,
  putStagingChunk,
} from "../adapters/storage/s3.ts";
import { commitUpload, writeArtifact } from "../domain/commit-flow.ts";
import { getCurrentState, renameArtifact, setRevisionCas } from "../domain/commits.ts";
import {
  applyOperationsAndFreeze,
  createTab,
  decideSuggestion,
  deleteTab,
  drizzleDocumentStore,
  ensureBlocks,
  listSuggestions,
  MAIN_TAB_ID,
  openDraft,
  publish,
  renameTab,
  reorderTabs,
  suggestOperations,
  textAt,
  type TabRecord,
} from "../domain/documents/service.ts";
import { createUpload, getUpload, listChunks, putChunk } from "../domain/staging.ts";
import { storeArtifactAsset } from "../routes/assets.ts";
import { currentSourceRevisionOf, sourceArtifactOf } from "../routes/artboard-sources.ts";
import type { AppDb, AppTx, Database } from "../adapters/postgres/db/client.ts";
import type { Storage } from "../adapters/storage/client.ts";

export function createMcpBackend(database: Database, storage: Storage, caps?: Partial<McpCaps>): McpBackend {
  const resolvedCaps: McpCaps = {
    maxArtifactBytes: caps?.maxArtifactBytes ?? MAX_ARTIFACT_BYTES,
    maxChunkBytes: caps?.maxChunkBytes ?? MAX_CHUNK_BYTES,
    maxCommentBody: caps?.maxCommentBody ?? MAX_COMMENT_BODY,
    maxCommentQuote: caps?.maxCommentQuote ?? MAX_COMMENT_QUOTE,
  };
  const db = database.db;
  const documents = drizzleDocumentStore(database);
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
        reason: "artifact_is_not_a_markdown_document",
        artifactKind: state.value.kind,
      };
    return { ok: true, value: { kind: state.value.kind } };
  };
  const canvasOf = async (ownerId: string, artifactId: string): Promise<McpResult<{ kind: string }>> => {
    const state = await ownedState(ownerId, artifactId);
    if (!state.ok) return state;
    if (!rendersScene(state.value.kind))
      return { ok: false, kind: "wrong_kind", reason: "artifact_is_not_a_canvas", artifactKind: state.value.kind };
    return { ok: true, value: { kind: state.value.kind } };
  };
  const tabValue = (tab: TabRecord): McpDocumentTab => ({
    tabId: tab.tabId,
    name: tab.name,
    position: tab.position,
    publishedSeq: tab.publishedSeq,
    currentRevisionId: tab.currentRevisionId,
  });
  const digestOfKey = async (storageKey: string): Promise<string | null> =>
    (
      await db
        .select({ sha256: artifactRevisions.sha256 })
        .from(artifactRevisions)
        .where(eq(artifactRevisions.storageKey, storageKey))
        .limit(1)
    )[0]?.sha256 ?? null;
  return {
    caps: resolvedCaps,
    createUpload: (input) => createUpload(db, input),
    putChunk: (input) => putChunk(db, input),
    getUpload: (uploadId, ownerId) => getUpload(db, uploadId, ownerId) as Promise<McpResult<McpUploadRow>>,
    listChunks: (uploadId, ownerId) => listChunks(db, uploadId, ownerId) as Promise<McpResult<McpChunkListing>>,
    commitUpload: (input) => commitUpload({ database, storage, ...input }),
    writeArtifact: (input) => writeArtifact({ database, storage, ...input }),
    putRevisionBytes: (input) =>
      putRevisionBytes({ storage, storageKey: newRevisionStorageKey(), sha256: input.sha256, bytes: input.bytes }),
    getRevisionBytes: async (input) => {
      const sha256 = await digestOfKey(input.storageKey);
      if (!sha256) return { ok: false, kind: "not_found", reason: "revision_not_stored" };
      return getRevisionBytes({ storage, storageKey: input.storageKey, sha256, maxBytes: input.maxBytes });
    },
    getStagingChunk: (sha256) => getStagingChunk(storage, sha256),
    putStagingChunk: (sha256, bytes) => putStagingChunk(storage, sha256, bytes),
    getCurrentState: (artifactId, ownerId) => getCurrentState(db, artifactId, ownerId),
    renameArtifact: (input) => renameArtifact(db, input),
    setRevisionCas: (input) => setRevisionCas(db, input),
    selectReadRevision: async (executor, ownerId, artifactId, revisionId) =>
      (await selectReadRevision(executorOf(executor), ownerId, artifactId, revisionId)) ?? null,
    commentDocument: async (executor, userId, artifactId, access, lock) =>
      (await commentDocument(executorOf(executor), userId, artifactId, access as "owner" | "shared", lock)) ?? null,
    findComment: async (executor, artifactId, commentId) =>
      ((await findComment(executorOf(executor), artifactId, commentId)) ?? null) as McpCommentRow | null,
    insertComment: (executor, input) => insertComment(executorOf(executor), input),
    listComments: (executor, artifactId, includeAuthors) =>
      listComments(executorOf(executor), artifactId, includeAuthors) as unknown as Promise<McpCommentRow[]>,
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
    documentCreate: async ({ ownerId, title, kind, text }: McpDocumentCreateInput) => {
      const body = text !== undefined && text.trim().length > 0 ? text : `# ${title}\n`;
      const bytes = new TextEncoder().encode(body);
      const written = await writeArtifact({
        database,
        storage,
        ownerId,
        bytes,
        title,
        kind: kind ?? "markdown",
      });
      if (!written.ok) return { ok: false, kind: written.kind, reason: written.reason };
      const opened = await openDraft({
        store: documents,
        storage,
        artifactId: written.value.artifactId,
      });
      if (!opened.ok) return { ok: false, kind: opened.kind, reason: opened.reason };
      return {
        ok: true,
        value: {
          artifactId: written.value.artifactId,
          revisionId: written.value.revisionId,
          revisionNumber: written.value.revisionNumber,
          sizeBytes: written.value.sizeBytes,
          observedSizeBytes: written.value.observedSizeBytes,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          seq: opened.value.seq,
        },
      };
    },
    documentOpen: async (ownerId: string, artifactId: string, tabId?: string): Promise<McpResult<McpDocumentState>> => {
      const described = await documentOf(ownerId, artifactId);
      if (!described.ok) return described;
      const opened = await openDraft({
        store: documents,
        storage,
        artifactId,
        tabId,
      });
      if (!opened.ok) return { ok: false, kind: opened.kind, reason: opened.reason };
      return {
        ok: true,
        value: {
          artifactId,
          kind: described.value.kind,
          seq: opened.value.seq,
          text: opened.value.text,
          ...(await versionOf(artifactId, tabId, opened.value.publishedSeq)),
        },
      };
    },
    documentDraft: async (
      ownerId: string,
      artifactId: string,
      tabId?: string,
    ): Promise<McpResult<McpDocumentDraft>> => {
      const state = await ownedState(ownerId, artifactId);
      if (!state.ok) return state;
      const opened = await openDraft({
        store: documents,
        storage,
        artifactId,
        tabId,
      });
      if (!opened.ok) return { ok: false, kind: opened.kind, reason: opened.reason };
      return {
        ok: true,
        value: {
          artifactId,
          kind: state.value.kind,
          seq: opened.value.seq,
          text: opened.value.text,
          ...(await versionOf(artifactId, tabId, opened.value.publishedSeq)),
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
    documentSource: async (
      ownerId: string,
      artifactId: string,
      tabId?: string,
    ): Promise<McpResult<McpDocumentSource>> => {
      const described = await documentOf(ownerId, artifactId);
      if (!described.ok) return described;
      const titled = (
        await db.select({ title: artifacts.title }).from(artifacts).where(eq(artifacts.id, artifactId)).limit(1)
      )[0];
      if (!titled) return { ok: false, kind: "not_found", reason: "artifact_not_visible_to_owner" };
      const opened = await openDraft({ store: documents, storage, artifactId, tabId });
      if (!opened.ok) return { ok: false, kind: opened.kind, reason: opened.reason };
      return {
        ok: true,
        value: {
          artifactId,
          title: titled.title ?? null,
          kind: described.value.kind,
          seq: opened.value.seq,
          text: opened.value.text,
        },
      };
    },
    documentTextAt: async (ownerId: string, artifactId: string, seq: number, tabId?: string) => {
      const described = await documentOf(ownerId, artifactId);
      if (!described.ok) return described;
      const resolved = await textAt({ store: documents, storage, artifactId, seq, tabId });
      if (!resolved.ok) return { ok: false, kind: resolved.kind, reason: resolved.reason };
      return { ok: true, value: { artifactId, seq: resolved.value.seq, text: resolved.value.text } };
    },
    documentBlocks: async (
      ownerId: string,
      artifactId: string,
      tabId?: string,
    ): Promise<McpResult<McpDocumentBlockRow[]>> => {
      const gated = await documentOf(ownerId, artifactId);
      if (!gated.ok) return gated;
      const rows = await ensureBlocks({ store: documents, artifactId, tabId });
      if (!rows.ok) return { ok: false, kind: rows.kind, reason: rows.reason };
      return {
        ok: true,
        value: rows.value.map((row) => ({
          blockId: row.blockId,
          kind: row.kind,
          ordinal: row.ordinal,
          line: row.line,
          endLine: row.endLine,
          hash: row.hash,
          seq: row.seq,
          rev: row.rev,
          intent: row.meta?.intent ?? null,
          deleted: row.deletedAt !== null,
        })),
      };
    },
    documentApply: async (input: McpDocumentApplyInput) => {
      const described = await documentOf(input.ownerId, input.artifactId);
      if (!described.ok) return described;
      const applied = await applyOperationsAndFreeze({
        store: documents,
        storage,
        artifactId: input.artifactId,
        authorKind: input.authorKind,
        authorId: input.authorId,
        baseSeq: input.baseSeq,
        idempotencyKey: input.idempotencyKey,
        ops: input.ops,
        tabId: input.tabId,
      });
      if (!applied.ok)
        return {
          ok: false,
          kind: applied.kind,
          reason: applied.reason,
          currentSeq: applied.currentSeq,
          opIndex: applied.opIndex,
          blockId: applied.blockId,
          currentHash: applied.currentHash,
          currentRev: applied.currentRev,
          nearest: applied.nearest,
        };
      return {
        ok: true,
        value: {
          artifactId: input.artifactId,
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
        },
      };
    },
    documentSuggest: async (input: McpDocumentSuggestInput) => {
      const described = await documentOf(input.ownerId, input.artifactId);
      if (!described.ok) return described;
      const suggested = await suggestOperations({
        store: documents,
        storage,
        artifactId: input.artifactId,
        authorKind: input.authorKind,
        authorId: input.authorId,
        baseSeq: input.baseSeq,
        ops: input.ops,
        tabId: input.tabId,
      });
      if (!suggested.ok)
        return {
          ok: false,
          kind: suggested.kind,
          reason: suggested.reason,
          opIndex: suggested.opIndex,
          blockId: suggested.blockId,
          currentHash: suggested.currentHash,
          currentRev: suggested.currentRev,
          nearest: suggested.nearest,
        };
      return { ok: true, value: suggested.value };
    },
    documentSuggestions: async (
      ownerId: string,
      artifactId: string,
      status?: McpSuggestionStatus,
      tabId?: string,
    ): Promise<McpResult<McpDocumentSuggestions>> => {
      const described = await documentOf(ownerId, artifactId);
      if (!described.ok) return described;
      const listed = await listSuggestions({ store: documents, artifactId, status, tabId });
      if (!listed.ok) return { ok: false, kind: listed.kind, reason: listed.reason };
      return {
        ok: true,
        value: {
          artifactId,
          suggestions: listed.value.map((row): McpSuggestionRow => ({
            id: row.id,
            status: row.status,
            author: { kind: row.authorKind, id: row.authorId },
            createdAt: row.createdAt,
            asOf: row.asOf,
            blocks: row.ops
              .slice()
              .sort((left, right) => left.opIndex - right.opIndex)
              .map((entry) => ({ suggestionId: row.id, blockId: entry.blockId, op: entry.op })),
          })),
        },
      };
    },
    documentDecide: async (input: McpDocumentDecideInput): Promise<McpResult<McpSuggestionDecided>> => {
      const found = await documents.readSuggestion?.(input.suggestionId);
      if (found === null || found === undefined)
        return { ok: false, kind: "not_found", reason: "suggestion_not_found" };
      const described = await documentOf(input.ownerId, found.artifactId);
      if (!described.ok) return described;
      if (input.tabId !== undefined && found.tabId !== input.tabId)
        return { ok: false, kind: "validation", reason: "unknown_tab" };
      const decided = await decideSuggestion({
        store: documents,
        storage,
        suggestionId: input.suggestionId,
        verdict: input.verdict,
        asOf: input.asOf,
        authorKind: input.authorKind,
        authorId: input.authorId,
      });
      if (!decided.ok)
        return {
          ok: false,
          kind: decided.kind,
          reason: decided.reason,
          currentSeq: decided.currentSeq,
          opIndex: decided.opIndex,
          blockId: decided.blockId,
          currentHash: decided.currentHash,
          currentRev: decided.currentRev,
          nearest: decided.nearest,
        };
      const applied = decided.value.applied;
      return {
        ok: true,
        value: {
          suggestionId: decided.value.suggestionId,
          status: decided.value.status,
          applied:
            applied === null
              ? null
              : {
                  seq: applied.seq,
                  blocks: applied.blocks,
                  deletedBlocks: applied.deletedBlocks,
                  notices: applied.notices,
                },
        },
      };
    },
    documentPublish: async (ownerId: string, artifactId: string, tabId?: string) => {
      const described = await documentOf(ownerId, artifactId);
      if (!described.ok) return described;
      const frozen = await publish({ store: documents, storage, artifactId, tabId });
      if (!frozen.ok) return { ok: false, kind: frozen.kind, reason: frozen.reason };
      const value = frozen.value;
      if (value.revisionId === null || value.revisionNumber === null || value.seqFrom === null)
        return { ok: false, kind: "nothing_to_publish", reason: "no_pending_operations" };
      return {
        ok: true,
        value: {
          artifactId,
          revisionId: value.revisionId,
          revisionNumber: value.revisionNumber,
          seqFrom: value.seqFrom,
          seqTo: value.publishedSeq,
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
        storage,
        artifactId: input.artifactId,
        tabId: input.tabId,
      });
      if (!deleted.ok) return { ok: false, kind: deleted.kind, reason: deleted.reason };
      return { ok: true, value: { artifactId: deleted.value.artifactId, tabId: deleted.value.tabId } };
    },
    sceneApply: async (input: McpSceneApplyInput): Promise<McpResult<McpSceneApplied>> => {
      const described = await canvasOf(input.ownerId, input.artifactId);
      if (!described.ok) return described;
      const applied = await applyOperationsAndFreeze({
        store: documents,
        storage,
        artifactId: input.artifactId,
        authorKind: input.authorKind,
        authorId: input.authorId,
        baseSeq: input.baseSeq,
        idempotencyKey: input.idempotencyKey,
        ops: input.ops,
        publishNow: true,
      });
      if (!applied.ok)
        return {
          ok: false,
          kind: applied.kind,
          reason: applied.reason,
          currentSeq: applied.currentSeq,
          opIndex: applied.opIndex,
          currentHtmlDigest: applied.currentHtmlDigest,
          artboard: applied.artboard,
        };
      return {
        ok: true,
        value: {
          artifactId: input.artifactId,
          seq: applied.value.seq,
          applied: applied.value.applied,
          replayed: applied.value.replayed,
          published: applied.value.published,
          revisionId: applied.value.revisionId,
          publishedSeq: applied.value.publishedSeq,
          publish: applied.value.publish,
          publishFailure: applied.value.publishFailure,
          boxes: applied.value.boxes,
          violations: applied.value.violations,
        },
      };
    },
    artboardStates: async (requesterId: string, refs: readonly McpArtboardRef[]): Promise<McpArtboardState[]> => {
      const states: McpArtboardState[] = [];
      for (const ref of refs) {
        const row = await sourceArtifactOf(db, requesterId, ref.artifactId, ref.revisionId);
        if (row === null) {
          states.push({
            ...ref,
            status: "unavailable",
            revisionNumber: null,
            currentRevisionId: null,
            currentRevisionNumber: null,
          });
          continue;
        }
        const latest = await currentSourceRevisionOf(db, requesterId, ref.artifactId);
        states.push({
          ...ref,
          status:
            row.deletedAt !== null
              ? "missing"
              : row.kind !== "html"
                ? "not_html"
                : row.revisionId === ref.revisionId
                  ? "ready"
                  : "missing",
          revisionNumber: row.revisionNumber,
          currentRevisionId: latest?.revisionId ?? null,
          currentRevisionNumber: latest?.revisionNumber ?? null,
        });
      }
      return states;
    },
    uploadAsset: async (input: McpAssetUploadInput): Promise<McpResult<McpAssetStored>> => {
      const state = await getCurrentState(db, input.artifactId, input.ownerId);
      if (!state.ok) return { ok: false, kind: state.kind, reason: state.reason };
      if (state.value.deletedAt) return { ok: false, kind: "gone", reason: "artifact_deleted" };
      const stored = await storeArtifactAsset({
        db,
        storage,
        artifactId: input.artifactId,
        contentType: input.contentType,
        bytes: input.bytes,
      });
      if (stored.ok) return stored;
      return {
        ok: false,
        kind: stored.code,
        reason: stored.reason,
        ...(stored.maxBytes === undefined ? {} : { maxBytes: stored.maxBytes }),
      };
    },
  };
}
