import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { ARTIFACT_TOOL_NAMES, DOCUMENT_TOOL_NAMES } from "@artiflow/contracts/artifacts";
import { documentExportResponseSchema } from "@artiflow/contracts/document";
import { acceptsTextOperations } from "@artiflow/domain/kinds";
import { PENDING_MARKER } from "@artiflow/domain/document-blocks";
import { PDFDocument } from "pdf-lib";
import type {
  McpBackend,
  McpDocumentSuggestInput,
  McpDocumentTabCreateInput,
  McpDocumentTabRenameInput,
  McpDocumentTabReorderInput,
  McpDocumentTabDeleteInput,
  McpSuggestionStatus,
  McpDocumentDecideInput,
  McpDocumentApplied,
  McpDocumentApplyInput,
  McpDocumentCreateInput,
  McpDocumentCreated,
  McpDocumentSource,
  McpDocumentState,
  McpDocumentTab,
  McpDocumentText,
  McpResult,
} from "@artiflow/mcp-server/ports";

import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { HtmlPdfError, type HtmlPdfPrinter } from "../apps/api/src/adapters/print/client.ts";
import {
  applyOperations,
  applyOperationsAndFreeze,
  createTab,
  deleteTab,
  ensureBlocks,
  openDraft,
  publish,
  textAt,
  type ArtifactDocumentState,
  type BlockRecord,
  type DocumentStore,
  type DraftRecord,
  type ListedSuggestion,
  type OperationRecord,
  type SnapshotRecord,
  type SuggestionOpRecord,
  type TabRecord,
  type SuggestionRecord,
  decideSuggestion,
  listSuggestions,
  renameTab,
  reorderTabs,
  suggestOperations,
} from "../apps/api/src/domain/documents/service.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { RULE_BLOCK_TEXT, jsonPayloadOf, textBlocksOf } from "./mcp-reply.ts";

const NOW = new Date("2026-11-21T12:00:00.000Z");
const OWNER = "user-1";
const WRITE_SCOPES = ["artifacts:write", "artifacts:read"];
const CAPS = {
  maxArtifactBytes: 16_777_216,
  maxChunkBytes: 1_048_576,
  maxCommentBody: 2000,
  maxCommentQuote: 500,
};

type FakeRevision = SnapshotRecord & { id: string; revision: number };
type FakeOperation = OperationRecord & { id: string };
type FakeArtifact = {
  ownerId: string;
  title: string;
  kind: string;
  publishedSeq: number;
  currentRevisionId: string | null;
};

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

function fakeWorkspace() {
  const storage = memoryStore();
  const artifacts = new Map<string, FakeArtifact>();
  const drafts = new Map<string, DraftRecord>();
  const blockRows = new Map<string, Map<string, BlockRecord>>();
  const tabs: TabRecord[] = [];
  const tabKey = (artifactId: string, tabId?: string): string => `${artifactId}\u0000${tabId ?? "main"}`;
  const rowsOf = (artifactId: string, tabId?: string): Map<string, BlockRecord> => {
    const key = tabKey(artifactId, tabId);
    const existing = blockRows.get(key);
    if (existing) return existing;
    const created = new Map<string, BlockRecord>();
    blockRows.set(key, created);
    return created;
  };
  const tabRow = (artifactId: string, tabId: string): TabRecord | undefined =>
    tabs.find((row) => row.artifactId === artifactId && row.tabId === tabId);
  const tabValue = (row: TabRecord): McpDocumentTab => ({
    tabId: row.tabId,
    name: row.name,
    position: row.position,
    publishedSeq: row.publishedSeq,
    currentRevisionId: row.currentRevisionId,
  });
  const operations: FakeOperation[] = [];
  const suggestions: ListedSuggestion[] = [];
  const revisions: FakeRevision[] = [];
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run, run);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  const store: DocumentStore = {
    async readArtifact(artifactId: string): Promise<ArtifactDocumentState | null> {
      const artifact = artifacts.get(artifactId);
      if (!artifact) return null;
      const mine = revisions.filter((row) => row.artifactId === artifactId);
      const current = mine.find((row) => row.id === artifact.currentRevisionId);
      return {
        artifactId,
        publishedSeq: artifact.publishedSeq,
        currentRevisionId: artifact.currentRevisionId,
        revisionCount: mine.length,
        latestSnapshot: current
          ? {
              storageKey: current.storageKey,
              sha256: current.sha256,
              formatVersion: current.formatVersion,
              createdAt: current.createdAt,
            }
          : null,
      };
    },
    async readDraft(artifactId: string, tabId?: string): Promise<DraftRecord | null> {
      return drafts.get(tabKey(artifactId, tabId)) ?? null;
    },
    async insertDraftIfAbsent(record: DraftRecord): Promise<DraftRecord> {
      const key = tabKey(record.artifactId, record.tabId);
      if (!drafts.has(key)) drafts.set(key, record);
      return drafts.get(key) as DraftRecord;
    },
    async readTabs(artifactId: string): Promise<TabRecord[]> {
      return tabs.filter((row) => row.artifactId === artifactId).map((row) => ({ ...row }));
    },
    async insertTab({ tab }: { tab: TabRecord }): Promise<{ inserted: boolean }> {
      if (tabRow(tab.artifactId, tab.tabId) !== undefined) return { inserted: false };
      tabs.push({ ...tab });
      return { inserted: true };
    },
    async renameTab(input: { artifactId: string; tabId: string; name: string }): Promise<boolean> {
      const row = tabRow(input.artifactId, input.tabId);
      if (row === undefined) return false;
      row.name = input.name;
      return true;
    },
    async reorderTabs(input: {
      artifactId: string;
      tabs: readonly { tabId: string; position: number }[];
    }): Promise<boolean> {
      if (input.tabs.some((entry) => tabRow(input.artifactId, entry.tabId) === undefined)) return false;
      for (const entry of input.tabs) {
        const row = tabRow(input.artifactId, entry.tabId);
        if (row !== undefined) row.position = entry.position;
      }
      return true;
    },
    async deleteTab(input: {
      artifactId: string;
      tabId: string;
    }): Promise<{ deleted: boolean; storageKeys: string[] }> {
      const row = tabRow(input.artifactId, input.tabId);
      if (row === undefined) return { deleted: false, storageKeys: [] };
      const mine = revisions.filter(
        (candidate) => candidate.artifactId === input.artifactId && (candidate.tabId ?? "main") === input.tabId,
      );
      const storageKeys = mine.map((candidate) => candidate.storageKey);
      tabs.splice(tabs.indexOf(row), 1);
      drafts.delete(tabKey(input.artifactId, input.tabId));
      blockRows.delete(tabKey(input.artifactId, input.tabId));
      for (const candidate of mine) revisions.splice(revisions.indexOf(candidate), 1);
      return { deleted: true, storageKeys };
    },
    async readOperation(artifactId: string, idempotencyKey: string): Promise<OperationRecord | null> {
      return operations.find((row) => row.artifactId === artifactId && row.idempotencyKey === idempotencyKey) ?? null;
    },
    async readBlocks(artifactId: string, tabId?: string): Promise<BlockRecord[]> {
      return [...rowsOf(artifactId, tabId).values()];
    },
    insertBlocks: (input) =>
      serial(async () => {
        const rows = rowsOf(input.artifactId, input.tabId);
        if ([...rows.values()].some((row) => row.deletedAt === null)) return { inserted: false };
        if (drafts.get(tabKey(input.artifactId, input.tabId))?.seq !== input.expectedSeq) return { inserted: false };
        for (const block of input.blocks) rows.set(block.blockId, block);
        return { inserted: true };
      }),
    async readSuggestions(
      artifactId: string,
      status?: McpSuggestionStatus,
      tabId?: string,
    ): Promise<ListedSuggestion[]> {
      const tab = tabId ?? "main";
      return suggestions
        .filter((row) => (row.tabId ?? "main") === tab)
        .filter((row) => row.artifactId === artifactId && (status === undefined || row.status === status))
        .map((row) => ({ ...row, ops: [...row.ops] }));
    },
    async readSuggestion(suggestionId: string): Promise<ListedSuggestion | null> {
      const row = suggestions.find((candidate) => candidate.id === suggestionId);
      return row === undefined
        ? null
        : { ...row, ops: [...row.ops].sort((left, right) => left.opIndex - right.opIndex) };
    },
    insertSuggestion: (input: { suggestion: SuggestionRecord; ops: readonly SuggestionOpRecord[] }) =>
      serial(async () => {
        if (suggestions.some((row) => row.id === input.suggestion.id)) return { inserted: false };
        suggestions.push({ ...input.suggestion, ops: input.ops.map((entry) => ({ ...entry })) });
        return { inserted: true };
      }),
    decideSuggestion: (input: {
      suggestionId: string;
      status: McpSuggestionStatus;
      decidedBy: string;
      decidedAt: Date;
    }) =>
      serial(async () => {
        const row = suggestions.find((candidate) => candidate.id === input.suggestionId);
        if (row === undefined || row.status !== "open") return false;
        row.status = input.status;
        row.decidedBy = input.decidedBy;
        row.decidedAt = input.decidedAt;
        return true;
      }),
    async readSnapshotAtOrBefore(artifactId: string, seq: number, tabId?: string) {
      const candidates = revisions
        .filter((row) => row.artifactId === artifactId && (row.tabId ?? "main") === (tabId ?? "main"))
        .filter((row) => row.seqTo <= seq)
        .sort((left, right) => right.seqTo - left.seqTo || right.revision - left.revision);
      const row = candidates[0];
      return row
        ? { seqTo: row.seqTo, storageKey: row.storageKey, sha256: row.sha256, formatVersion: row.formatVersion }
        : null;
    },
    async readAppliedOperations(
      artifactId: string,
      afterSeq: number,
      toSeq: number,
      tabId?: string,
    ): Promise<OperationRecord[]> {
      return operations
        .filter((row) => row.artifactId === artifactId && row.result === "applied")
        .filter((row) => (row.tabId ?? "main") === (tabId ?? "main"))
        .filter((row) => row.seq > afterSeq && row.seq <= toSeq)
        .sort((left, right) => left.seq - right.seq);
    },
    commitOperation: (input) =>
      serial(async () => {
        if (operations.some((row) => row.idempotencyKey === input.operation.idempotencyKey))
          return { committed: false };
        if (
          input.draft &&
          operations.some(
            (row) =>
              row.artifactId === input.operation.artifactId &&
              row.result === "applied" &&
              row.seq === input.operation.seq,
          )
        )
          return { committed: false };
        operations.push({ ...input.operation, id: `op-${operations.length + 1}` });
        if (input.draft) drafts.set(tabKey(input.draft.artifactId, input.draft.tabId), input.draft);
        if (input.blocks !== undefined && input.blocks.length > 0) {
          const rows = rowsOf(input.operation.artifactId, input.operation.tabId);
          for (const block of input.blocks) rows.set(block.blockId, block);
        }
        return { committed: true };
      }),
    commitSnapshot: (input) =>
      serial(async () => {
        const artifact = artifacts.get(input.revision.artifactId);
        if (!artifact) return { committed: false, revisionId: null, revisionNumber: null };
        const tabId = input.revision.tabId ?? "main";
        const row = tabId === "main" ? undefined : tabRow(input.revision.artifactId, tabId);
        if (tabId !== "main" && row === undefined) return { committed: false, revisionId: null, revisionNumber: null };
        const publishedSeq = row === undefined ? artifact.publishedSeq : row.publishedSeq;
        if (
          publishedSeq !== input.expectedPublishedSeq ||
          (drafts.get(tabKey(input.revision.artifactId, tabId))?.seq ?? 0) !== input.expectedDraftSeq
        )
          return { committed: false, revisionId: null, revisionNumber: null };
        const revisionNumber =
          revisions.filter((current) => current.artifactId === input.revision.artifactId).length + 1;
        const id = `revision-${revisions.length + 1}`;
        revisions.push({ ...input.revision, tabId, id, revision: revisionNumber });
        if (row === undefined) {
          artifact.publishedSeq = input.revision.seqTo;
          artifact.currentRevisionId = id;
        } else {
          row.publishedSeq = input.revision.seqTo;
          row.currentRevisionId = id;
        }
        return { committed: true, revisionId: id, revisionNumber };
      }),
  };
  const seed = (input: { ownerId: string; title: string; kind: string; text: string }): McpDocumentCreated => {
    const artifactId = `artifact-${artifacts.size + 1}`;
    const bytes = new TextEncoder().encode(input.text);
    const storageKey = `artifacts/${artifactId}-1`;
    storage.driver.seed(storageKey, bytes);
    const revisionId = `revision-${revisions.length + 1}`;
    revisions.push({
      id: revisionId,
      revision: 1,
      artifactId,
      formatVersion: 1,
      seqFrom: 0,
      seqTo: 0,
      sizeBytes: bytes.length,
      sha256: digestOf(bytes),
      storageKey,
      blockIndex: null,
      createdAt: NOW,
    });
    artifacts.set(artifactId, {
      ownerId: input.ownerId,
      title: input.title,
      kind: input.kind,
      publishedSeq: 0,
      currentRevisionId: revisionId,
    });
    tabs.push({ artifactId, tabId: "main", name: "Main", position: 0, publishedSeq: 0, currentRevisionId: revisionId });
    return {
      artifactId,
      revisionId,
      revisionNumber: 1,
      sizeBytes: bytes.length,
      observedSizeBytes: bytes.length,
      sha256: digestOf(bytes),
      seq: 0,
    };
  };
  const gate = async (ownerId: string, artifactId: string): Promise<McpResult<{ kind: string }>> => {
    const artifact = artifacts.get(artifactId);
    if (!artifact || artifact.ownerId !== ownerId)
      return { ok: false, kind: "not_found", reason: "artifact_not_visible_to_owner" };
    if (!acceptsTextOperations(artifact.kind))
      return {
        ok: false,
        kind: "wrong_kind",
        reason: "artifact_is_not_a_markdown_document",
        artifactKind: artifact.kind,
      };
    return { ok: true, value: { kind: artifact.kind } };
  };
  const backend: McpBackend = {
    caps: CAPS,
    documentCreate: async ({
      ownerId,
      title,
      kind,
      text,
    }: McpDocumentCreateInput): Promise<McpResult<McpDocumentCreated>> => {
      const body = text !== undefined && text.trim().length > 0 ? text : `# ${title}\n`;
      const created = seed({ ownerId, title, kind: kind ?? "markdown", text: body });
      const opened = await openDraft({ store, artifactStore: storage.store, artifactId: created.artifactId });
      if (!opened.ok) return { ok: false, kind: opened.kind, reason: opened.reason };
      return { ok: true, value: { ...created, seq: opened.value.seq } };
    },
    documentOpen: async (ownerId: string, artifactId: string, tabId?: string): Promise<McpResult<McpDocumentState>> => {
      const gated = await gate(ownerId, artifactId);
      if (!gated.ok) return gated;
      const opened = await openDraft({ store, artifactStore: storage.store, artifactId, tabId });
      if (!opened.ok) return { ok: false, kind: opened.kind, reason: opened.reason };
      if ("doc" in opened.value) return { ok: false, kind: "validation", reason: "version_mismatch" };
      return {
        ok: true,
        value: { artifactId, kind: gated.value.kind, seq: opened.value.seq, text: opened.value.text },
      };
    },
    documentTextAt: async (
      ownerId: string,
      artifactId: string,
      seq: number,
      tabId?: string,
    ): Promise<McpResult<McpDocumentText>> => {
      const gated = await gate(ownerId, artifactId);
      if (!gated.ok) return gated;
      const resolved = await textAt({ store, artifactStore: storage.store, artifactId, seq, tabId });
      if (!resolved.ok) return { ok: false, kind: resolved.kind, reason: resolved.reason };
      if ("doc" in resolved.value) return { ok: false, kind: "validation", reason: "version_mismatch" };
      return { ok: true, value: { artifactId, seq: resolved.value.seq, text: resolved.value.text } };
    },
    documentBlocks: async (ownerId: string, artifactId: string, tabId?: string) => {
      const gated = await gate(ownerId, artifactId);
      if (!gated.ok) return gated;
      const rows = await ensureBlocks({ store, artifactId, tabId });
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
    documentSource: async (
      ownerId: string,
      artifactId: string,
      tabId?: string,
    ): Promise<McpResult<McpDocumentSource>> => {
      const gated = await gate(ownerId, artifactId);
      if (!gated.ok) return gated;
      const artifact = artifacts.get(artifactId);
      if (artifact === undefined) return { ok: false, kind: "not_found", reason: "artifact_not_visible_to_owner" };
      const opened = await openDraft({ store, artifactStore: storage.store, artifactId, tabId });
      if (!opened.ok) return { ok: false, kind: opened.kind, reason: opened.reason };
      if ("doc" in opened.value) return { ok: false, kind: "validation", reason: "version_mismatch" };
      return {
        ok: true,
        value: {
          artifactId,
          title: artifact.title,
          kind: gated.value.kind,
          seq: opened.value.seq,
          text: opened.value.text,
        },
      };
    },
    documentApply: async (input: McpDocumentApplyInput): Promise<McpResult<McpDocumentApplied>> => {
      const gated = await gate(input.ownerId, input.artifactId);
      if (!gated.ok) return gated;
      const applied = await applyOperationsAndFreeze({
        store,
        artifactStore: storage.store,
        artifactId: input.artifactId,
        tabId: input.tabId,
        authorKind: input.authorKind,
        authorId: input.authorId,
        baseSeq: input.baseSeq,
        idempotencyKey: input.idempotencyKey,
        ops: input.ops,
        now: NOW,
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
      const gated = await gate(input.ownerId, input.artifactId);
      if (!gated.ok) return gated;
      const suggested = await suggestOperations({
        store,
        artifactStore: storage.store,
        artifactId: input.artifactId,
        tabId: input.tabId,
        authorKind: input.authorKind,
        authorId: input.authorId,
        baseSeq: input.baseSeq,
        ops: input.ops,
        now: NOW,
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
        };
      return { ok: true, value: suggested.value };
    },
    documentSuggestions: async (ownerId: string, artifactId: string, status?: McpSuggestionStatus, tabId?: string) => {
      const gated = await gate(ownerId, artifactId);
      if (!gated.ok) return gated;
      const listed = await listSuggestions({ store, artifactId, status, tabId });
      if (!listed.ok) return { ok: false, kind: listed.kind, reason: listed.reason };
      return {
        ok: true,
        value: {
          artifactId,
          suggestions: listed.value.map((row) => ({
            id: row.id,
            status: row.status,
            author: { kind: row.authorKind, id: row.authorId },
            createdAt: row.createdAt,
            asOf: row.asOf,
            blocks: [...row.ops]
              .sort((left, right) => left.opIndex - right.opIndex)
              .map((entry) => ({ suggestionId: row.id, blockId: entry.blockId, op: entry.op })),
          })),
        },
      };
    },
    documentDecide: async (input: McpDocumentDecideInput) => {
      const found = suggestions.find((row) => row.id === input.suggestionId);
      if (found === undefined) return { ok: false, kind: "not_found", reason: "suggestion_not_found" };
      const gated = await gate(input.ownerId, found.artifactId);
      if (!gated.ok) return gated;
      if (input.tabId !== undefined && input.tabId !== (found.tabId ?? "main"))
        return { ok: false, kind: "validation", reason: "unknown_tab" };
      const decided = await decideSuggestion({
        store,
        artifactStore: storage.store,
        suggestionId: input.suggestionId,
        verdict: input.verdict,
        asOf: input.asOf,
        authorKind: input.authorKind,
        authorId: input.authorId,
        now: NOW,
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
      return {
        ok: true,
        value: {
          suggestionId: decided.value.suggestionId,
          status: decided.value.status,
          applied:
            decided.value.applied === null
              ? null
              : {
                  seq: decided.value.applied.seq,
                  blocks: decided.value.applied.blocks,
                  deletedBlocks: decided.value.applied.deletedBlocks,
                  notices: decided.value.applied.notices,
                },
        },
      };
    },
    documentPublish: async (ownerId: string, artifactId: string, tabId?: string) => {
      const gated = await gate(ownerId, artifactId);
      if (!gated.ok) return gated;
      const frozen = await publish({ store, artifactStore: storage.store, artifactId, tabId, now: NOW });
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
    documentTabs: async (ownerId: string, artifactId: string) => {
      const gated = await gate(ownerId, artifactId);
      if (!gated.ok) return gated;
      return {
        ok: true,
        value: tabs
          .filter((row) => row.artifactId === artifactId)
          .slice()
          .sort((left, right) => left.position - right.position || left.tabId.localeCompare(right.tabId))
          .map(tabValue),
      };
    },
    documentTabCreate: async (input: McpDocumentTabCreateInput) => {
      const gated = await gate(input.ownerId, input.artifactId);
      if (!gated.ok) return gated;
      const created = await createTab({
        store,
        artifactId: input.artifactId,
        tabId: input.tabId,
        name: input.name,
        position: input.position,
      });
      if (!created.ok) return { ok: false, kind: created.kind, reason: created.reason };
      return { ok: true, value: tabValue(created.value) };
    },
    documentTabRename: async (input: McpDocumentTabRenameInput) => {
      const gated = await gate(input.ownerId, input.artifactId);
      if (!gated.ok) return gated;
      const renamed = await renameTab({
        store,
        artifactId: input.artifactId,
        tabId: input.tabId,
        name: input.name,
      });
      if (!renamed.ok) return { ok: false, kind: renamed.kind, reason: renamed.reason };
      return { ok: true, value: tabValue(renamed.value) };
    },
    documentTabReorder: async (input: McpDocumentTabReorderInput) => {
      const gated = await gate(input.ownerId, input.artifactId);
      if (!gated.ok) return gated;
      const reordered = await reorderTabs({ store, artifactId: input.artifactId, tabIds: input.tabIds });
      if (!reordered.ok) return { ok: false, kind: reordered.kind, reason: reordered.reason };
      return { ok: true, value: reordered.value.map(tabValue) };
    },
    documentTabDelete: async (input: McpDocumentTabDeleteInput) => {
      const gated = await gate(input.ownerId, input.artifactId);
      if (!gated.ok) return gated;
      const deleted = await deleteTab({
        store,
        artifactStore: storage.store,
        artifactId: input.artifactId,
        tabId: input.tabId,
      });
      if (!deleted.ok) return { ok: false, kind: deleted.kind, reason: deleted.reason };
      return { ok: true, value: { artifactId: deleted.value.artifactId, tabId: deleted.value.tabId } };
    },
  } as unknown as McpBackend;
  return {
    backend,
    store,
    storage,
    artifacts,
    drafts,
    operations,
    revisions,
    blockRows,
    suggestions,
    tabs,
    tabKey,
    seed,
  };
}

type ToolPayload = Record<string, unknown>;
type ToolResult = { isError?: boolean; content?: unknown; structuredContent?: unknown };

const connect = async (
  workspace: ReturnType<typeof fakeWorkspace>,
  scopes: string[] = WRITE_SCOPES,
  printClient?: HtmlPdfPrinter,
): Promise<{
  callTool: (name: string, args: ToolPayload) => Promise<ToolResult>;
  names: string[];
  tools: { name: string; _meta?: { ui?: unknown } }[];
}> => {
  const server = createArtifactTools({
    backend: workspace.backend,
    requireScope: "artifacts:write",
    readScope: "artifacts:read",
    ...(printClient === undefined ? {} : { printClient }),
  })({ userId: OWNER, scopes });
  const client = new Client({ name: "document-tools-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(clientTransport), client.connect(serverTransport)]);
  const tools = (await client.listTools()).tools as unknown as { name: string; _meta?: { ui?: unknown } }[];
  return {
    callTool: (name, args) => client.callTool({ name, arguments: args }) as Promise<ToolResult>,
    names: tools.map((tool) => tool.name),
    tools,
  };
};

const payloadOf = (result: ToolResult): ToolPayload => jsonPayloadOf(result) as ToolPayload;
const ok = (result: ToolResult): ToolPayload => {
  assert.equal(result.isError ?? false, false, JSON.stringify(payloadOf(result)));
  return payloadOf(result);
};
const refused = (result: ToolResult, error: string): ToolPayload => {
  assert.equal(result.isError, true, `expected a typed refusal, got ${JSON.stringify(payloadOf(result))}`);
  const payload = payloadOf(result);
  assert.equal(payload.error, error, JSON.stringify(payload));
  return payload;
};
const textOf = (workspace: ReturnType<typeof fakeWorkspace>, artifactId: string): string => {
  const draft = workspace.drafts.get(workspace.tabKey(artifactId));
  if (!draft) return "";
  return (draft.state as { text: string }).text;
};
const seqOf = (workspace: ReturnType<typeof fakeWorkspace>, artifactId: string): number | undefined =>
  workspace.drafts.get(workspace.tabKey(artifactId))?.seq;

const BIG_DOCUMENT = (): string => {
  const section = (index: number): string =>
    `## Section ${index}\n\n${Array.from({ length: 1000 }, (_, word) => `w${index}-${word}`).join(" ")}`;
  return ["# Big document", ...Array.from({ length: 20 }, (_, index) => section(index + 1))].join("\n\n");
};

test("document_create creates a document inside the product with no upload step", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes" }));
  assert.deepEqual(Object.keys(created).sort(), [
    "artifactId",
    "notices",
    "observedSizeBytes",
    "pending",
    "revisionId",
    "revisionNumber",
    "seq",
    "sha256",
    "sizeBytes",
  ]);
  assert.deepEqual(created.pending, [], "a create without an outline has no pending block");
  assert.deepEqual(created.notices, [], "and nothing to notice");
  assert.equal(created.seq, 0);
  assert.equal(created.revisionNumber, 1);
  assert.equal("createUpload" in workspace.backend, false, "the created document needs no staging upload");
  assert.equal(workspace.revisions.length, 1, "the initial text is the first published snapshot");
  assert.equal(workspace.operations.length, 0, "creation writes no operation row");
  assert.equal(textOf(workspace, String(created.artifactId)), "# Notes\n", "the title seeds the first heading");
  const outline = ok(await callTool("document_outline", { artifactId: created.artifactId }));
  const blocks = outline.blocks as ToolPayload[];
  assert.deepEqual(
    blocks.map((block) => [block.kind, block.line, block.level]),
    [["heading", 1, 1]],
    "the seeded document is one level-one heading",
  );
});

test("one replace_text on a twenty-thousand-word document appends one operation row and no snapshot object", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const text = BIG_DOCUMENT();
  assert.equal(text.split(" ").length > 20_000, true, "the fixture is over twenty thousand words");
  const created = ok(await callTool("document_create", { title: "Big", text }));
  const indexed = ok(await callTool("document_outline", { artifactId: created.artifactId })).blocks as ToolPayload[];
  assert.equal(indexed.length > 1, true, "the fixture indexes its blocks before the edit");
  const revisionsBefore = workspace.revisions.length;
  const objectsBefore = workspace.storage.driver.objects.size;
  const applied = ok(
    await callTool("document_apply", {
      artifactId: created.artifactId,
      baseSeq: 0,
      idempotencyKey: "edit-1",
      ops: [{ op: "replace_text", find: "w1-1 ", replace: "w1-1 edited " }],
    }),
  );
  const { blocks, deletedBlocks, notices, ...fixed } = applied;
  assert.deepEqual(notices, [], "a text edit ends no pending block");
  assert.deepEqual(fixed, {
    artifactId: created.artifactId,
    tabId: "main",
    baseSeq: 0,
    seq: 1,
    applied: 1,
    replayed: false,
    published: false,
    revisionId: null,
    publishedSeq: 0,
    publish: "pending",
    publishFailure: null,
  });
  assert.equal((blocks as ToolPayload[]).length, 1, "the rewritten paragraph is the one changed block");
  const retired = deletedBlocks as string[];
  assert.equal(
    retired.includes(String((blocks as ToolPayload[])[0]?.id)),
    false,
    "a block the batch changed is never also reported as retired",
  );
  assert.equal(workspace.operations.length, 1, "exactly one operation row");
  assert.equal(workspace.operations[0]?.seq, 1);
  assert.equal(workspace.revisions.length, revisionsBefore, "no new snapshot object");
  assert.equal(workspace.storage.driver.objects.size, objectsBefore, "nothing reached storage again");
  assert.match(textOf(workspace, String(created.artifactId)), /w1-1 edited w1-2/);
});

test("document_apply below the threshold reports published false and writes no snapshot", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: "# Notes\n" }));
  const artifactId = String(created.artifactId);
  const before = workspace.storage.driver.objects.size;
  const first = ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "edit-1",
      ops: [{ op: "append_blocks", text: "first" }],
    }),
  );
  const second = ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 1,
      idempotencyKey: "edit-2",
      ops: [{ op: "append_blocks", text: "second" }],
    }),
  );
  assert.deepEqual([first.published, first.revisionId], [false, null]);
  assert.deepEqual([second.published, second.revisionId], [false, null]);
  assert.equal(workspace.operations.length, 2, "one operation row per accepted write");
  assert.equal(workspace.revisions.length, 1, "no snapshot below the threshold");
  assert.equal(workspace.storage.driver.objects.size, before, "no snapshot object is written");
  assert.equal(workspace.artifacts.get(artifactId)?.publishedSeq, 0, "the published pointer stays where it was");
});

test("the operation that crosses the freeze threshold publishes the edited text", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: "# Notes\n" }));
  const artifactId = String(created.artifactId);
  for (let index = 1; index <= 99; index += 1) {
    const applied = ok(
      await callTool("document_apply", {
        artifactId,
        baseSeq: index - 1,
        idempotencyKey: `op-${index}`,
        ops: [{ op: "append_blocks", text: `- block ${index}` }],
      }),
    );
    assert.deepEqual([applied.published, applied.revisionId], [false, null], `operation ${index} is below`);
  }
  assert.equal(workspace.revisions.length, 1, "ninety-nine operations create no snapshot");
  const crossing = ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 99,
      idempotencyKey: "op-100",
      ops: [{ op: "replace_text", find: "# Notes", replace: "# Notes edited" }],
    }),
  );
  assert.equal(crossing.published, true, "the hundredth operation freezes");
  assert.equal(typeof crossing.revisionId, "string");
  assert.equal(workspace.revisions.length, 2, "exactly one new snapshot");
  const snapshot = workspace.revisions[1] as FakeRevision;
  assert.equal(snapshot.id, crossing.revisionId);
  assert.deepEqual([snapshot.seqFrom, snapshot.seqTo, snapshot.formatVersion], [1, 100, 1]);
  assert.equal(snapshot.revision, 2);
  const bytes = workspace.storage.driver.objects.get(snapshot.storageKey)?.bytes;
  assert.ok(bytes, "the snapshot reaches storage");
  const published = new TextDecoder().decode(bytes);
  assert.equal(published, textOf(workspace, artifactId), "the snapshot bytes are the canonical text");
  assert.match(published, /# Notes edited/, "the snapshot a viewer reads carries the edit");
  assert.equal(createHash("sha256").update(bytes).digest("hex"), snapshot.sha256);
  assert.equal(workspace.artifacts.get(artifactId)?.publishedSeq, 100, "publishedSeq moves with the snapshot");
  assert.equal(workspace.artifacts.get(artifactId)?.currentRevisionId, snapshot.id);
  assert.equal(workspace.operations.length, 100, "every operation still has its own row");
});

test("document_publish freezes below the threshold and refuses when nothing is pending", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: "# Notes\n" }));
  const artifactId = String(created.artifactId);
  ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "edit-1",
      ops: [{ op: "replace_text", find: "# Notes", replace: "# Published" }],
    }),
  );
  ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 1,
      idempotencyKey: "edit-2",
      ops: [{ op: "append_blocks", text: "tail" }],
    }),
  );
  assert.equal(workspace.revisions.length, 1, "two operations alone publish nothing");
  const published = ok(await callTool("document_publish", { artifactId }));
  assert.deepEqual(published, {
    artifactId,
    revisionId: (workspace.revisions[1] as FakeRevision).id,
    revisionNumber: 2,
    seqFrom: 1,
    seqTo: 2,
    tabId: "main",
  });
  const bytes = workspace.storage.driver.objects.get((workspace.revisions[1] as FakeRevision).storageKey)?.bytes;
  assert.ok(bytes, "the published snapshot reaches storage");
  assert.equal(new TextDecoder().decode(bytes), textOf(workspace, artifactId));
  assert.match(new TextDecoder().decode(bytes), /# Published/);
  assert.equal(workspace.artifacts.get(artifactId)?.publishedSeq, 2);
  const again = refused(await callTool("document_publish", { artifactId }), "nothing_to_publish");
  assert.equal(again.message, "no_pending_operations", "the empty publish names its reason");
  assert.equal(workspace.revisions.length, 2, "a refused publish writes no snapshot");
  assert.equal(workspace.operations.length, 2);
  assert.equal(workspace.storage.driver.objects.size, 2, "a refused publish writes no object");
});

test("the six previously registered document tools keep the answers they already had", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const shape = (payload: ToolPayload): string[] => Object.keys(payload).sort();
  const created = ok(await callTool("document_create", { title: "Notes", text: "# Title\n\nparagraph\n" }));
  assert.deepEqual(
    shape(created),
    [
      "artifactId",
      "notices",
      "observedSizeBytes",
      "pending",
      "revisionId",
      "revisionNumber",
      "seq",
      "sha256",
      "sizeBytes",
    ],
    "a create answers ids, sizes and the sequence box; it writes no content back",
  );
  assert.deepEqual(
    [created.pending, created.notices],
    [[], []],
    "a create with text and no outline reports no skeleton and nothing to notice",
  );
  const projection = ["artifactId", "blockCount", "blocks", "kind", "lineCount", "seq", "tabId", "versionState"];
  assert.deepEqual(shape(ok(await callTool("document_outline", { artifactId: created.artifactId }))), projection);
  assert.deepEqual(shape(ok(await callTool("document_read", { artifactId: created.artifactId }))), projection);
  assert.deepEqual(shape(ok(await callTool("document_query", { artifactId: created.artifactId, kind: "heading" }))), [
    "artifactId",
    "matchCount",
    "matches",
    "seq",
    "tabId",
    "truncated",
    "versionState",
  ]);
  assert.deepEqual(shape(ok(await callTool("document_diff", { artifactId: created.artifactId, fromSeq: 0 }))), [
    "artifactId",
    "changeCount",
    "changes",
    "fromSeq",
    "tabId",
    "toSeq",
    "truncated",
    "versionState",
  ]);
  assert.deepEqual(
    shape(
      ok(
        await callTool("document_apply", {
          artifactId: created.artifactId,
          baseSeq: 0,
          idempotencyKey: "shape",
          ops: [{ op: "append_blocks", text: "tail" }],
        }),
      ),
    ),
    [
      "applied",
      "artifactId",
      "baseSeq",
      "blocks",
      "deletedBlocks",
      "notices",
      "publish",
      "publishFailure",
      "published",
      "publishedSeq",
      "replayed",
      "revisionId",
      "seq",
      "tabId",
    ],
    "document_apply keeps its fields and reports the publication state and the block delta",
  );
});

test("a windowed read returns only the requested blocks or range and a far smaller payload", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const text = BIG_DOCUMENT();
  const created = ok(await callTool("document_create", { title: "Big", text }));
  const outline = ok(await callTool("document_outline", { artifactId: created.artifactId }));
  const blocks = outline.blocks as ToolPayload[];
  assert.equal(outline.lineCount, text.split("\n").length);
  assert.equal(JSON.stringify(outline).includes("w1-1"), false, "the outline never carries the text");
  const target = blocks[4] as ToolPayload;
  const window = ok(await callTool("document_read", { artifactId: created.artifactId, blockIds: [target.id] }));
  const readBlocks = window.blocks as ToolPayload[];
  assert.equal(readBlocks.length, 1);
  assert.equal(readBlocks[0]?.id, target.id);
  assert.equal(readBlocks[0]?.line, target.line);
  assert.equal(text.includes(String(readBlocks[0]?.text)), true, "the read text is the run of source lines");
  assert.equal(JSON.stringify(window).length * 10 < text.length, true, "the payload is far smaller than the document");
  const range = ok(await callTool("document_read", { artifactId: created.artifactId, from: 1, to: 3 }));
  assert.deepEqual(range.lines, text.split("\n").slice(0, 3));
  assert.equal(range.from, 1);
  assert.equal(range.to, 3);
  const projection = ok(await callTool("document_read", { artifactId: created.artifactId }));
  assert.equal(projection.blocks instanceof Array, true, "the default answer is the outline projection");
  assert.equal(Object.keys(projection).includes("lines"), false);
  assert.equal(JSON.stringify(projection).length * 10 < text.length, true);
});

test("the document reads lead with the external-content rule and report where the draft stands", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Guide", text: GUIDE }));
  const artifactId = String(created.artifactId);
  const range = await callTool("document_read", { artifactId, from: 1, to: 2 });
  assert.equal(textBlocksOf(range.content)[1], RULE_BLOCK_TEXT, "the rule follows the JSON block a client parses");
  const lines = ok(range);
  assert.deepEqual(lines.provenance, { external: ["lines[]"] });
  assert.deepEqual(lines.versionState, {
    content: "draft",
    draftSeq: 0,
    publishedSeq: 0,
    revisionId: null,
    unpublished: false,
  });
  const outline = ok(await callTool("document_outline", { artifactId }));
  assert.equal("provenance" in outline, false, "an outline of blocks with no intent carries no written text");
  const skeleton = ok(await callTool("document_create", { title: "Spec", outline: [{ intent: "Intro" }] }));
  assert.deepEqual(
    ok(await callTool("document_outline", { artifactId: skeleton.artifactId })).provenance,
    { external: ["blocks[].intent"] },
    "a skeleton outline carries the intent each pending block was born with",
  );
  const projected = ok(
    await callTool("document_read", { artifactId, blockIds: [(outline.blocks as ToolPayload[])[1]?.id] }),
  );
  assert.deepEqual(projected.provenance, { external: ["blocks[].text"] }, "a block read carries its own text");
  const found = ok(await callTool("document_query", { artifactId, text: "intro" }));
  assert.equal("provenance" in found, false, "a query of blocks with no intent carries no written text");
  const applied = await callTool("document_apply", {
    artifactId,
    baseSeq: 0,
    idempotencyKey: "plain-confirmation",
    ops: [{ op: "append_blocks", text: "## More" }],
  });
  const confirmation = ok(applied);
  assert.equal(textBlocksOf(applied.content).length, 1, "a confirmation is one JSON block and nothing else");
  assert.equal("provenance" in confirmation, false, "a sequence and two arrays hold no text written by people");
  assert.equal("versionState" in confirmation, false, "a write reports the sequences it stored itself");
});

test("a block id that names no block refuses and names the search that recovers it", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: GUIDE }));
  const before = textOf(workspace, String(created.artifactId));
  const failure = refused(
    await callTool("document_apply", {
      artifactId: created.artifactId,
      baseSeq: 0,
      idempotencyKey: "unknown-block",
      ops: [{ op: "replace_block", blockId: "b_missing", markdown: "the missing sentence" }],
    }),
    "invalid_operation",
  );
  assert.equal(failure.message, "unknown_block");
  assert.deepEqual(failure.recovery, {
    tool: "document_query",
    arguments: { artifactId: created.artifactId, text: "the missing sentence" },
    nextStep: "Find the block you meant by searching the current draft, then address the id it answers.",
    resend: false,
  });
  assert.equal(textOf(workspace, String(created.artifactId)), before, "the refused batch wrote nothing");
  assert.equal(seqOf(workspace, String(created.artifactId)), 0);
});

test("document_outline and document_query return ids that document_read accepts", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(
    await callTool("document_create", {
      title: "Notes",
      text: "# Title\n\nintro paragraph\n\n- first\n- second\n\n```\ncode()\n```\n\n| a | b |\n| --- | --- |",
    }),
  );
  const outline = ok(await callTool("document_outline", { artifactId: created.artifactId }));
  const blocks = outline.blocks as ToolPayload[];
  assert.deepEqual(
    blocks.map((block) => block.kind),
    ["heading", "paragraph", "list-item", "list-item", "code-fence", "table"],
  );
  assert.equal(blocks[0]?.level, 1, "headings carry their level");
  assert.equal(blocks[1]?.level, undefined, "paragraphs carry no level");
  const byText = ok(await callTool("document_query", { artifactId: created.artifactId, text: "second" }));
  const byKind = ok(await callTool("document_query", { artifactId: created.artifactId, kind: "heading" }));
  assert.deepEqual(
    (byText.matches as ToolPayload[]).map((match) => Object.keys(match).sort()),
    [["id", "kind", "line"]],
    "query answers with ids and line numbers only",
  );
  for (const id of [
    ...blocks.map((block) => block.id),
    ...(byText.matches as ToolPayload[]).map((m) => m.id),
    ...(byKind.matches as ToolPayload[]).map((m) => m.id),
  ]) {
    const read = ok(await callTool("document_read", { artifactId: created.artifactId, blockIds: [id] }));
    assert.equal((read.blocks as ToolPayload[])[0]?.id, id, `document_read accepts ${String(id)}`);
  }
});

const BLOCK_ID_RE = /^b_[0-9a-f]{8}$/;
const BLOCK_HASH_RE = /^[0-9a-f]{16}$/;
const GUIDE = "# Guide\n\nintro paragraph\n\n- first\n- second\n\nclosing paragraph\n";

test("document_outline answers a minted id, hash and rev per block, and two calls agree", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Guide", text: GUIDE }));
  const first = ok(await callTool("document_outline", { artifactId: created.artifactId }));
  const blocks = first.blocks as ToolPayload[];
  assert.deepEqual(
    blocks.map((block) => block.kind),
    ["heading", "paragraph", "list-item", "list-item", "paragraph"],
  );
  for (const block of blocks) {
    assert.match(String(block.id), BLOCK_ID_RE, "every id is a minted block id, never derived from the text");
    assert.match(String(block.hash), BLOCK_HASH_RE);
    assert.equal(block.rev, 0, "an unpublished draft answers the sequence that last touched it");
  }
  const second = ok(await callTool("document_outline", { artifactId: created.artifactId }));
  assert.deepEqual(second.blocks, first.blocks, "a second outline answers the same ids, hashes and revs");
});

test("editing one block keeps every other block id and changes only that block's hash", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Guide", text: GUIDE }));
  const before = ok(await callTool("document_outline", { artifactId: created.artifactId })).blocks as ToolPayload[];
  const edited = ok(
    await callTool("document_apply", {
      artifactId: created.artifactId,
      baseSeq: 0,
      idempotencyKey: "edit-one-paragraph",
      ops: [{ op: "replace_text", find: "intro paragraph", replace: "intro paragraph extended" }],
    }),
  );
  assert.equal(edited.applied, 1);
  const after = ok(await callTool("document_outline", { artifactId: created.artifactId })).blocks as ToolPayload[];
  assert.equal(after.length, before.length, "a text replacement inside a block adds no block");
  assert.equal(after[1]?.id, before[1]?.id, "the edited block survives the edit with its id");
  assert.notEqual(after[1]?.hash, before[1]?.hash, "its content hash is the new one");
  assert.equal(after[1]?.rev, 1, "the edit sequence is the revision that touched it");
  for (const index of [0, 2, 3, 4]) {
    assert.equal(after[index]?.id, before[index]?.id, `block ${index} keeps its id`);
    assert.equal(after[index]?.hash, before[index]?.hash, `block ${index} keeps its hash`);
    assert.equal(after[index]?.rev, 0, `block ${index} was not touched by the edit`);
  }
});

test("document_read answers the text of the block its stable id names", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Guide", text: GUIDE }));
  const blocks = ok(await callTool("document_outline", { artifactId: created.artifactId })).blocks as ToolPayload[];
  const target = blocks[4] as ToolPayload;
  assert.equal(target.kind, "paragraph");
  const window = ok(await callTool("document_read", { artifactId: created.artifactId, blockIds: [target.id] }));
  const read = (window.blocks as ToolPayload[])[0] as ToolPayload;
  assert.equal(read.id, target.id, "the answer names the id that was asked for");
  assert.deepEqual([read.line, read.endLine], [target.line, target.endLine]);
  assert.equal(read.text, "closing paragraph");
});

test("reading the id of a deleted block answers unknown_block with the nearest live blocks", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Guide", text: GUIDE }));
  const before = ok(await callTool("document_outline", { artifactId: created.artifactId })).blocks as ToolPayload[];
  const target = before[3] as ToolPayload;
  assert.equal(target.line, 6, "the fixture puts the second list item on line six");
  ok(
    await callTool("document_apply", {
      artifactId: created.artifactId,
      baseSeq: 0,
      idempotencyKey: "delete-one-list-item",
      ops: [
        {
          op: "delete_range",
          start: { line: 6, column: 1 },
          end: { line: 7, column: 1 },
        },
      ],
    }),
  );
  const after = ok(await callTool("document_outline", { artifactId: created.artifactId })).blocks as ToolPayload[];
  assert.equal(
    after.some((block) => block.id === target.id),
    false,
    "a deleted block leaves the live index",
  );
  const gone = refused(
    await callTool("document_read", { artifactId: created.artifactId, blockIds: [target.id] }),
    "unknown_block",
  );
  assert.equal(gone.blockId, target.id);
  assert.equal(gone.deleted, true, "the index still knows the id and reports it as deleted");
  const nearest = gone.nearest as ToolPayload[];
  assert.equal(nearest.length, 3, "three live neighbours at most");
  assert.equal(
    nearest.some((block) => block.id === target.id),
    false,
    "the deleted id is never offered as its own neighbour",
  );
  for (const block of nearest) {
    assert.equal(
      after.some((live) => live.id === block.id),
      true,
      "every neighbour is a live block",
    );
    assert.deepEqual(Object.keys(block).sort(), ["id", "kind", "line"]);
  }
  const distances = nearest.map((block) => Math.abs(Number(block.line) - Number(target.line)));
  assert.deepEqual(
    distances,
    [...distances].sort((left, right) => left - right),
    "nearest is ordered by line distance",
  );
});

test("an artifact with no block index gets one on its first document_outline", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Guide", text: GUIDE }));
  assert.equal(workspace.blockRows.size, 0, "neither creation nor openDraft writes the index");
  const outline = ok(await callTool("document_outline", { artifactId: created.artifactId }));
  const rows = workspace.blockRows.get(workspace.tabKey(String(created.artifactId)));
  assert.ok(rows, "the first outline mints the index");
  assert.equal(rows.size, (outline.blocks as ToolPayload[]).length, "one row per scanned block");
  for (const row of rows.values()) {
    assert.equal(row.seq, 0, "the rows carry the draft sequence that minted them");
    assert.equal(row.rev, 0);
    assert.equal(row.deletedAt, null);
  }
  const again = ok(await callTool("document_outline", { artifactId: created.artifactId }));
  assert.deepEqual(again.blocks, outline.blocks, "the backfilled index is the one the second outline reads");
  assert.equal(
    workspace.blockRows.get(workspace.tabKey(String(created.artifactId)))?.size,
    rows.size,
    "a second outline mints nothing",
  );
});

test("an index that disagrees with the draft text refuses with both counts instead of wrong ids", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Guide", text: GUIDE }));
  const outline = ok(await callTool("document_outline", { artifactId: created.artifactId }));
  const rows = workspace.blockRows.get(workspace.tabKey(String(created.artifactId)));
  assert.ok(rows);
  rows.delete((rows.values().next().value as BlockRecord).blockId);
  const drifted = refused(
    await callTool("document_outline", { artifactId: created.artifactId }),
    "block_index_out_of_sync",
  );
  assert.equal(drifted.scannedBlocks, (outline.blocks as ToolPayload[]).length);
  assert.equal(drifted.indexedBlocks, rows.size);
  const read = refused(
    await callTool("document_read", { artifactId: created.artifactId, blockIds: ["b_00000000"] }),
    "block_index_out_of_sync",
  );
  assert.equal(read.scannedBlocks, drifted.scannedBlocks, "a read by id refuses on the same drift");
  const lines = ok(await callTool("document_read", { artifactId: created.artifactId, from: 1, to: 1 }));
  assert.deepEqual(lines.lines, ["# Guide"], "a line window needs no index and still answers");
});

test("a stale baseSeq is refused with the current sequence", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes" }));
  ok(
    await callTool("document_apply", {
      artifactId: created.artifactId,
      baseSeq: 0,
      idempotencyKey: "edit-1",
      ops: [{ op: "append_blocks", text: "## More" }],
    }),
  );
  const stale = refused(
    await callTool("document_apply", {
      artifactId: created.artifactId,
      baseSeq: 0,
      idempotencyKey: "edit-2",
      ops: [{ op: "append_blocks", text: "## Later" }],
    }),
    "concurrent_edit",
  );
  assert.equal(stale.currentSeq, 1);
  assert.deepEqual(stale.recovery, {
    tool: "document_outline",
    arguments: { artifactId: created.artifactId },
    nextStep:
      "Re-read, rebuild the batch against what you read, and apply it with baseSeq set to the currentSeq of this refusal.",
    resend: false,
  });
  assert.equal(workspace.operations.length, 1, "a stale write appends no row");
  assert.equal(seqOf(workspace, String(created.artifactId)), 1);
});

test("replaying the same idempotencyKey applies exactly once", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes" }));
  const args = {
    artifactId: created.artifactId,
    baseSeq: 0,
    idempotencyKey: "same-key",
    ops: [{ op: "append_blocks", text: "## Once" }],
  };
  const first = ok(await callTool("document_apply", args));
  const replay = ok(await callTool("document_apply", args));
  assert.equal(first.replayed, false);
  assert.equal(replay.replayed, true);
  assert.equal(replay.seq, 1);
  assert.equal(workspace.operations.length, 1, "the replay appends no row");
  assert.equal(textOf(workspace, String(created.artifactId)).match(/## Once/g)?.length, 1, "applied exactly once");
  const reused = refused(
    await callTool("document_apply", { ...args, ops: [{ op: "append_blocks", text: "## Twice" }] }),
    "invalid_operation",
  );
  assert.equal(reused.message, "request_payload_mismatch", "the reused key names why the batch was refused");
  assert.deepEqual(
    reused.recovery,
    {
      tool: "document_apply",
      arguments: {},
      nextStep: "Send the corrected batch with a new idempotencyKey and baseSeq set to currentSeq.",
      resend: false,
    },
    "resending the same bytes is exactly what must not happen",
  );
  assert.equal(textOf(workspace, String(created.artifactId)).includes("## Twice"), false, "and nothing was written");
});

test("a stale block guard refuses the whole batch and names the live block", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(
    await callTool("document_create", { title: "Notes", text: "# Title\n\nfirst paragraph\n\nsecond paragraph\n" }),
  );
  const artifactId = String(created.artifactId);
  const outline = ok(await callTool("document_outline", { artifactId }));
  const blocks = outline.blocks as ToolPayload[];
  const target = blocks[1] as ToolPayload;
  const before = textOf(workspace, artifactId);
  const failure = refused(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "stale-guard",
      ops: [
        { op: "replace_block", blockId: target.id, markdown: "new first", ifHash: "0".repeat(64) },
        { op: "append_blocks", text: "## Extra" },
      ],
    }),
    "invalid_operation",
  );
  assert.equal(failure.message, "stale_block", "the named reason travels");
  assert.equal(failure.opIndex, 0, "the blocked operation index is reported");
  assert.equal(failure.blockId, target.id);
  assert.equal(failure.currentHash, target.hash, "the caller learns the live hash");
  assert.equal(failure.currentRev, target.rev, "and the live revision");
  assert.deepEqual(
    failure.recovery,
    {
      tool: "document_read",
      arguments: { artifactId, blockIds: [target.id] },
      nextStep: "Read the current text of that block and rebuild the operation against the hash and rev it reports.",
      resend: false,
    },
    "the refusal names the read that recovers it",
  );
  assert.equal(textOf(workspace, artifactId), before, "nothing was written, not even the later operation");
  assert.equal(seqOf(workspace, artifactId), 0, "the sequence is unchanged");

  const fresh = await callTool("document_apply", {
    artifactId,
    baseSeq: 0,
    idempotencyKey: "fresh-guard",
    ops: [{ op: "replace_block", blockId: target.id, markdown: "new first", ifHash: target.hash }],
  });
  assert.equal(fresh.isError ?? false, false, JSON.stringify(fresh));
  const after = ok(await callTool("document_outline", { artifactId }));
  const rows = after.blocks as ToolPayload[];
  assert.equal(rows[1]?.id, target.id, "replace_block keeps the id it rewrote");
  assert.notEqual(rows[1]?.rev, target.rev, "the rewritten block records the batch that changed it");
  assert.notEqual(rows[1]?.hash, target.hash, "and the hash of its new text");
  assert.equal(textOf(workspace, artifactId), "# Title\n\nnew first\n\nsecond paragraph\n");
});

const GUARDED_DOC = "# Title\n\nfirst paragraph\n\nsecond paragraph\n";

test("two fully guarded batches on different blocks both apply, the second with a stale baseSeq", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: GUARDED_DOC }));
  const artifactId = String(created.artifactId);
  const before = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  const first = ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "agent-a",
      ops: [
        {
          op: "replace_block",
          blockId: before[1]?.id,
          markdown: "first paragraph, edited by A",
          ifHash: before[1]?.hash,
        },
      ],
    }),
  );
  assert.equal(first.seq, 1);
  const second = ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "agent-b",
      ops: [
        {
          op: "replace_block",
          blockId: before[2]?.id,
          markdown: "second paragraph, edited by B",
          ifHash: before[2]?.hash,
        },
      ],
    }),
  );
  assert.equal(second.seq, 2, "a fully guarded batch applies at the current sequence");
  assert.equal(
    textOf(workspace, artifactId),
    "# Title\n\nfirst paragraph, edited by A\n\nsecond paragraph, edited by B\n",
    "both guarded edits landed on their own block",
  );
  assert.equal(workspace.operations.length, 2, "each guarded batch appended one row");
});

test("the same stale baseSeq still refuses an unguarded batch and writes nothing", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: GUARDED_DOC }));
  const artifactId = String(created.artifactId);
  const before = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "agent-a",
      ops: [{ op: "replace_block", blockId: before[1]?.id, markdown: "edited by A", ifHash: before[1]?.hash }],
    }),
  );
  const text = textOf(workspace, artifactId);
  const unguarded = refused(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "agent-b-text-op",
      ops: [
        { op: "replace_block", blockId: before[2]?.id, markdown: "edited by B", ifHash: before[2]?.hash },
        { op: "append_blocks", text: "appended by B" },
      ],
    }),
    "concurrent_edit",
  );
  assert.equal(unguarded.currentSeq, 1, "the caller learns the live sequence");
  assert.equal(textOf(workspace, artifactId), text, "the unguarded batch wrote nothing");
  assert.equal(seqOf(workspace, artifactId), 1, "and advanced no sequence");
  const unguardedWithoutGuard = refused(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "agent-b-no-guard",
      ops: [{ op: "replace_block", blockId: before[2]?.id, markdown: "edited by B again" }],
    }),
    "concurrent_edit",
  );
  assert.equal(unguardedWithoutGuard.currentSeq, 1, "a block op without ifHash leaves the batch unguarded");
  assert.equal(textOf(workspace, artifactId), text, "still nothing written");
});

test("a fully guarded batch with a stale guard refuses and leaves the text and sequence untouched", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: GUARDED_DOC }));
  const artifactId = String(created.artifactId);
  const before = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "agent-a",
      ops: [{ op: "replace_block", blockId: before[1]?.id, markdown: "edited by A", ifHash: before[1]?.hash }],
    }),
  );
  const text = textOf(workspace, artifactId);
  const stale = refused(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "agent-b-stale-guard",
      ops: [
        { op: "replace_block", blockId: before[1]?.id, markdown: "edited by B", ifHash: before[1]?.hash },
        { op: "replace_block", blockId: before[2]?.id, markdown: "also edited by B", ifHash: before[2]?.hash },
      ],
    }),
    "invalid_operation",
  );
  assert.equal(stale.message, "stale_block", "the guard that no longer matches names its reason");
  assert.equal(stale.opIndex, 0);
  assert.equal(stale.blockId, before[1]?.id);
  assert.equal(textOf(workspace, artifactId), text, "one stale guard refuses the whole guarded batch");
  assert.equal(seqOf(workspace, artifactId), 1, "and writes no sequence");
});

test("the reply names exactly the blocks it changed or minted and the ids it retired", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Guide", text: GUIDE }));
  const artifactId = String(created.artifactId);
  const before = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  const edited = before[1] as ToolPayload;
  const retired = before[3] as ToolPayload;
  const applied = ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "delta-batch",
      ops: [
        { op: "replace_block", blockId: edited.id, markdown: "intro paragraph extended", ifHash: edited.hash },
        { op: "insert_blocks", afterBlockId: before[0]?.id, markdown: "a brand new note" },
        { op: "delete_block", blockId: retired.id, ifHash: retired.hash },
      ],
    }),
  );
  const changed = applied.blocks as ToolPayload[];
  assert.deepEqual(
    changed.map((block) => Object.keys(block).sort()),
    [
      ["endLine", "hash", "id", "line", "rev"],
      ["endLine", "hash", "id", "line", "rev"],
    ],
    "every changed block answers id, line, endLine, hash and rev",
  );
  const after = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  const afterById = new Map(after.map((block) => [String(block.id), block] as const));
  const changedIds = changed.map((block) => String(block.id)).sort();
  const minted = after.filter((block) => !before.some((row) => row.id === block.id));
  assert.equal(minted.length, 1, "the inserted block is the only minted one");
  assert.deepEqual(
    changedIds,
    [String(edited.id), String(minted[0]?.id)].sort(),
    "the reply lists the rewritten block and the minted one, and nothing else",
  );
  for (const block of changed) {
    const live = afterById.get(String(block.id));
    assert.ok(live, "a listed block is live after the batch");
    assert.deepEqual(
      [block.line, block.endLine, block.hash, block.rev],
      [live.line, live.endLine, live.hash, live.rev],
    );
  }
  assert.deepEqual(applied.deletedBlocks, [retired.id], "the retired block id is reported");
  assert.equal(
    after.some((block) => block.id === retired.id),
    false,
    "a retired id is no longer live",
  );
  const nothing = ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: applied.seq,
      idempotencyKey: "no-op",
      ops: [
        {
          op: "replace_block",
          blockId: edited.id,
          markdown: "intro paragraph extended",
          ifHash: afterById.get(String(edited.id))?.hash,
        },
      ],
    }),
  );
  assert.deepEqual(nothing.blocks, [], "a batch that changes no block answers an empty blocks array");
  assert.deepEqual(nothing.deletedBlocks, [], "and no retired ids");
});

test("a batch with a failing operation reports its index and leaves the text and sequence unchanged", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: "# Title\n\nkept\n" }));
  const before = textOf(workspace, String(created.artifactId));
  const failure = refused(
    await callTool("document_apply", {
      artifactId: created.artifactId,
      baseSeq: 0,
      idempotencyKey: "bad-batch",
      ops: [
        { op: "append_blocks", text: "## Extra" },
        { op: "replace_text", find: "absent", replace: "nothing" },
      ],
    }),
    "invalid_operation",
  );
  assert.equal(failure.opIndex, 1, "the failing operation index is reported");
  assert.equal(failure.message, "text_not_found", "the named reason travels");
  assert.equal(textOf(workspace, String(created.artifactId)), before, "the text is unchanged");
  assert.equal(seqOf(workspace, String(created.artifactId)), 0, "the sequence is unchanged");
  assert.equal(workspace.operations.length, 1, "the refused batch appends its rejected row");
  assert.equal(workspace.operations[0]?.result, "rejected");
  const outline = ok(await callTool("document_outline", { artifactId: created.artifactId }));
  assert.equal(outline.seq, 0, "the tool still reports the unchanged sequence");
  assert.equal((outline.blocks as ToolPayload[]).length, 2, "no partial application");
});

test("document_diff reports a change made through the service by another author", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(
    await callTool("document_create", { title: "Notes", text: "# Title\n\nfirst paragraph\n\nsecond paragraph\n" }),
  );
  const artifactId = String(created.artifactId);
  ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "agent-1",
      ops: [{ op: "replace_text", find: "second paragraph", replace: "second paragraph edited" }],
    }),
  );
  const human = await applyOperations({
    store: workspace.store,
    artifactStore: workspace.storage.store,
    artifactId,
    authorKind: "person",
    authorId: "human-1",
    baseSeq: 1,
    idempotencyKey: "human-edit",
    ops: [{ op: "replace_text", find: "# Title", replace: "# Renamed" }],
    now: NOW,
  });
  assert.equal(human.ok, true, human.ok ? "" : human.reason);
  const diff = ok(await callTool("document_diff", { artifactId, fromSeq: 1 }));
  assert.equal(diff.fromSeq, 1);
  assert.equal(diff.toSeq, 2, "the current sequence is the default right side");
  const changes = diff.changes as ToolPayload[];
  assert.equal(changes.length, 1, "only the block the other author changed is reported");
  assert.equal(changes[0]?.status, "changed");
  assert.equal(changes[0]?.line, 1);
  assert.equal(changes[0]?.fromLine, 1);
  assert.equal(typeof changes[0]?.id, "string");
  assert.equal(typeof changes[0]?.fromId, "string");
  assert.notEqual(changes[0]?.id, changes[0]?.fromId, "a changed block keeps its previous identity as fromId");
  const fromCreation = ok(await callTool("document_diff", { artifactId, fromSeq: 0, toSeq: 2 }));
  assert.deepEqual(
    (fromCreation.changes as ToolPayload[]).map((change) => change.status),
    ["changed", "changed"],
    "both edits are reported against the created document",
  );
});

test("every document_* tool refuses a kind whose write mode is not text operations", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const html = workspace.seed({ ownerId: OWNER, title: "Page", kind: "html", text: "<p>page</p>" });
  const refusals: [string, ToolPayload][] = [
    ["document_outline", { artifactId: html.artifactId }],
    ["document_read", { artifactId: html.artifactId }],
    ["document_query", { artifactId: html.artifactId, text: "page" }],
    ["document_diff", { artifactId: html.artifactId, fromSeq: 0 }],
    [
      "document_apply",
      { artifactId: html.artifactId, baseSeq: 0, idempotencyKey: "html", ops: [{ op: "append_blocks", text: "x" }] },
    ],
    ["document_publish", { artifactId: html.artifactId }],
    [
      "document_suggest",
      { artifactId: html.artifactId, ops: [{ op: "delete_block", blockId: "b_00000000", ifHash: "0".repeat(16) }] },
    ],
    ["document_suggestions", { artifactId: html.artifactId }],
    ["document_create", { title: "Page", kind: "html" }],
    ["document_export", { artifactId: html.artifactId, format: "markdown" }],
    ["document_tabs", { artifactId: html.artifactId }],
    ["document_tab_create", { artifactId: html.artifactId, tabId: "b", name: "Second" }],
    ["document_tab_rename", { artifactId: html.artifactId, tabId: "main", name: "Renamed" }],
    ["document_tab_reorder", { artifactId: html.artifactId, tabIds: ["main"] }],
    ["document_tab_delete", { artifactId: html.artifactId, tabId: "main" }],
  ];
  for (const [name, args] of refusals) {
    const payload = refused(await callTool(name, args), "wrong_kind");
    if (name !== "document_create") assert.equal(payload.kind, "html", `${name} names the refused kind`);
  }
  assert.equal(workspace.drafts.has(html.artifactId), false, "a refused kind materialises no draft");
  assert.equal(workspace.operations.length, 0, "a refused kind writes no operation");
  assert.equal(workspace.revisions.length, 1, "a refused create adds no snapshot");
});

test("every document_* tool checks the scope of its own call", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace, []);
  const calls: [string, ToolPayload][] = [
    ["document_create", { title: "Notes" }],
    ["document_outline", { artifactId: "artifact-1" }],
    ["document_read", { artifactId: "artifact-1" }],
    ["document_query", { artifactId: "artifact-1", text: "x" }],
    ["document_diff", { artifactId: "artifact-1", fromSeq: 0 }],
    [
      "document_apply",
      { artifactId: "artifact-1", baseSeq: 0, idempotencyKey: "k", ops: [{ op: "append_blocks", text: "x" }] },
    ],
    ["document_publish", { artifactId: "artifact-1" }],
    [
      "document_suggest",
      { artifactId: "artifact-1", ops: [{ op: "delete_block", blockId: "b_00000000", ifHash: "0".repeat(16) }] },
    ],
    ["document_suggestions", { artifactId: "artifact-1" }],
    ["document_decide", { suggestionId: "sg_000000000000", verdict: "accept" }],
    ["document_export", { artifactId: "artifact-1", format: "markdown" }],
    ["document_tabs", { artifactId: "artifact-1" }],
    ["document_tab_create", { artifactId: "artifact-1", tabId: "b", name: "Second" }],
    ["document_tab_rename", { artifactId: "artifact-1", tabId: "main", name: "Renamed" }],
    ["document_tab_reorder", { artifactId: "artifact-1", tabIds: ["main"] }],
    ["document_tab_delete", { artifactId: "artifact-1", tabId: "main" }],
  ];
  for (const [name, args] of calls) refused(await callTool(name, args), "insufficient_scope");
  assert.equal(workspace.revisions.length, 0, "no scope means no write");
});

test("the document tools register alongside every artifact tool", async () => {
  const workspace = fakeWorkspace();
  const { names } = await connect(workspace);
  assert.deepEqual(names.slice().sort(), [...ARTIFACT_TOOL_NAMES].sort());
  for (const name of [
    "artifact_write",
    "artifact_edit_lines",
    "artifact_get_markdown",
    "artifact_commit",
    "artifact_start_upload",
  ])
    assert.equal(names.includes(name), true, `${name} stays registered`);
});

test("the document tools answer in JSON only: no UI binding, no HTML and no URLs", async () => {
  const workspace = fakeWorkspace();
  const { callTool, tools } = await connect(workspace);
  for (const name of DOCUMENT_TOOL_NAMES) {
    const tool = tools.find((candidate) => candidate.name === name);
    assert.ok(tool, `${name} is advertised`);
    assert.equal(tool._meta?.ui, undefined, `${name} binds no UI resource`);
  }
  const created = ok(await callTool("document_create", { title: "Notes", text: "# Title\n\nparagraph\n" }));
  const responses = [
    created,
    ok(await callTool("document_outline", { artifactId: created.artifactId })),
    ok(await callTool("document_read", { artifactId: created.artifactId })),
    ok(await callTool("document_query", { artifactId: created.artifactId, kind: "heading" })),
    ok(await callTool("document_diff", { artifactId: created.artifactId, fromSeq: 0 })),
    ok(
      await callTool("document_apply", {
        artifactId: created.artifactId,
        baseSeq: 0,
        idempotencyKey: "json-only",
        ops: [{ op: "append_blocks", text: "tail" }],
      }),
    ),
    ok(await callTool("document_publish", { artifactId: created.artifactId })),
  ];
  for (const response of responses) {
    const serialized = JSON.stringify(response);
    assert.equal(serialized.includes("<"), false, "no HTML reaches the wire");
    assert.equal(/https?:\/\//.test(serialized), false, "no URL reaches the wire");
  }
});

const skeletonOf = (title: string, intents: readonly string[]): string =>
  [`# ${title}`, ...intents.map((intent) => `${PENDING_MARKER} ${intent}`)].join("\n\n") + "\n";

test("a document is born as a skeleton of pending sections that later become content", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const intents = ["Context", "Decision", "Follow-up"];
  const created = ok(
    await callTool("document_create", { title: "RFC", outline: intents.map((intent) => ({ intent })) }),
  );
  const artifactId = String(created.artifactId);
  assert.equal(
    textOf(workspace, artifactId),
    skeletonOf("RFC", intents),
    "the title plus one pending block per intent",
  );
  const pending = created.pending as ToolPayload[];
  assert.deepEqual(
    pending.map((entry) => entry.intent),
    intents,
    "the creation reports each section with its intent",
  );
  for (const entry of pending) assert.match(String(entry.id), /^b_[0-9a-f]{8}$/);
  assert.equal(new Set(pending.map((entry) => entry.id)).size, 3, "every section has its own id");
  assert.deepEqual(created.notices, [], "a creation has nothing to notice");

  const outlined = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  assert.deepEqual(
    outlined.map((block) => [block.kind, block.intent]),
    [
      ["heading", undefined],
      ["pending", "Context"],
      ["pending", "Decision"],
      ["pending", "Follow-up"],
    ],
    "the index holds the skeleton blocks with their kind and intent",
  );
  assert.deepEqual(
    outlined.slice(1).map((block) => block.id),
    pending.map((entry) => entry.id),
    "the ids the creation reported are the indexed ids",
  );

  const read = ok(await callTool("document_read", { artifactId, blockIds: pending.map((entry) => entry.id) }));
  assert.deepEqual(
    (read.blocks as ToolPayload[]).map((block) => block.intent),
    intents,
    "reading a pending block by id answers its intent",
  );
  const queried = ok(await callTool("document_query", { artifactId, kind: "pending" }));
  assert.equal(queried.matchCount, 3, "pending is queryable by kind");

  const heading = outlined[0] as ToolPayload;
  const edited = ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "retitle",
      ops: [{ op: "replace_block", blockId: heading.id, markdown: "# RFC v2" }],
    }),
  );
  assert.deepEqual(edited.notices, [], "editing a filled block ends no pending block");
  const after = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  assert.deepEqual(
    after.slice(1).map((block) => [block.id, block.intent]),
    pending.map((entry) => [entry.id, entry.intent]),
    "editing another block keeps every pending id stable",
  );
});

test("replacing or deleting a pending block ends it and says so in the notices", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(
    await callTool("document_create", { title: "Spec", outline: [{ intent: "Scope" }, { intent: "Plan" }] }),
  );
  const artifactId = String(created.artifactId);
  const pending = created.pending as ToolPayload[];
  const scope = pending[0] as ToolPayload;
  const plan = pending[1] as ToolPayload;
  const filled = ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "fill-scope",
      ops: [{ op: "replace_block", blockId: scope.id, markdown: "## Scope\n\nWhat this covers." }],
    }),
  );
  assert.deepEqual(filled.notices, [{ code: "pending_ended", ids: [scope.id] }], "the ended block is named");
  const rewritten = filled.blocks as ToolPayload[];
  assert.deepEqual(
    [rewritten.length, rewritten[0]?.id, rewritten[1]?.line],
    [2, scope.id, 5],
    "replace_block keeps the id it rewrote and mints the block its new content adds",
  );
  assert.equal(
    textOf(workspace, artifactId),
    `# Spec\n\n## Scope\n\nWhat this covers.\n\n${PENDING_MARKER} Plan\n`,
    "the skeleton block became its content in place",
  );
  const outlined = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  const filledBlock = outlined.find((block) => block.id === scope.id) as ToolPayload;
  assert.equal(filledBlock.kind, "heading", "the filled block is no longer pending");
  assert.equal("intent" in filledBlock, false, "and carries no intent");
  const stillPending = outlined.find((block) => block.id === plan.id) as ToolPayload;
  assert.deepEqual([stillPending.kind, stillPending.intent], ["pending", "Plan"], "the other section still waits");

  const dropped = ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 1,
      idempotencyKey: "drop-plan",
      ops: [{ op: "delete_block", blockId: plan.id }],
    }),
  );
  assert.deepEqual(dropped.notices, [{ code: "pending_ended", ids: [plan.id] }], "a deleted pending block also ends");
  assert.equal(textOf(workspace, artifactId), "# Spec\n\n## Scope\n\nWhat this covers.\n");
});

test("an invalid outline refuses with validation and creates nothing", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const blank = refused(
    await callTool("document_create", { title: "Spec", outline: [{ intent: "   " }] }),
    "validation",
  );
  assert.equal(blank.message, "outline_intent_out_of_range", "an empty intent names its range");
  const crowded = refused(
    await callTool("document_create", {
      title: "Spec",
      outline: Array.from({ length: 21 }, (_, index) => ({ intent: `Section ${index + 1}` })),
    }),
    "validation",
  );
  assert.equal(crowded.message, "outline_exceeds_the_section_cap", "more than twenty sections is refused");
  assert.equal("recovery" in crowded, false, "a schema refusal has no call that would succeed unchanged");
  const split = refused(
    await callTool("document_create", { title: "Spec", outline: [{ intent: "two\nlines" }] }),
    "validation",
  );
  assert.equal(split.message, "outline_intent_is_one_line", "a section intent is a single line");
  const both = refused(
    await callTool("document_create", { title: "Spec", text: "# Spec\n", outline: [{ intent: "Scope" }] }),
    "validation",
  );
  assert.equal(both.message, "outline_and_text_are_exclusive", "text and outline never fight over the first draft");
  assert.equal(workspace.artifacts.size, 0, "a refused outline creates no artifact");
  assert.equal(workspace.drafts.size, 0, "and no draft");
});

const PROPOSAL_DOCUMENT = "# Notes\n\nfirst paragraph\n\nsecond paragraph\n\nthird paragraph\n";

const proposedOn = async (
  callTool: (name: string, args: ToolPayload) => Promise<ToolResult>,
  artifactId: string,
): Promise<{ blocks: ToolPayload[]; suggestionId: string; asOf: string }> => {
  const blocks = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  const first = blocks[1] as ToolPayload;
  const second = blocks[2] as ToolPayload;
  const third = blocks[3] as ToolPayload;
  const suggested = ok(
    await callTool("document_suggest", {
      artifactId,
      ops: [
        { op: "replace_block", blockId: second.id, ifHash: second.hash, markdown: "second paragraph, revised" },
        { op: "delete_block", blockId: third.id, ifHash: third.hash },
        { op: "insert_blocks", afterBlockId: first.id, ifHash: first.hash, markdown: "inserted paragraph" },
      ],
    }),
  );
  return { blocks, suggestionId: String(suggested.suggestionId), asOf: String(suggested.asOf) };
};

test("a suggestion stores a proposal and never touches the draft or its sequence", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: PROPOSAL_DOCUMENT }));
  const artifactId = String(created.artifactId);
  const before = { text: textOf(workspace, artifactId), seq: seqOf(workspace, artifactId) };
  const blocks = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  const second = blocks[2] as ToolPayload;
  const third = blocks[3] as ToolPayload;
  const suggested = ok(
    await callTool("document_suggest", {
      artifactId,
      ops: [
        { op: "replace_block", blockId: second.id, ifHash: second.hash, markdown: "second paragraph, revised" },
        { op: "delete_block", blockId: third.id, ifHash: third.hash },
      ],
    }),
  );
  assert.deepEqual(Object.keys(suggested).sort(), ["asOf", "members", "status", "suggestionId", "tabId"]);
  assert.equal(suggested.status, "open");
  assert.deepEqual(suggested.members, [second.id, third.id], "the reply names the blocks it was drafted on");
  assert.match(String(suggested.suggestionId), /^sg_[0-9a-z]{12}$/);
  assert.match(String(suggested.asOf), /^[0-9a-f]{64}$/, "the proposal carries the digest of its basis");
  assert.deepEqual(
    { text: textOf(workspace, artifactId), seq: seqOf(workspace, artifactId) },
    before,
    "the draft text and its sequence are untouched",
  );
  assert.equal(workspace.operations.length, 0, "a proposal writes no operation row");
  const read = ok(await callTool("document_read", { artifactId, blockIds: [second.id] }));
  assert.equal((read.blocks as ToolPayload[])[0]?.text, "second paragraph", "the plain read hides the proposal");
  const listed = ok(await callTool("document_suggestions", { artifactId }));
  const [entry] = listed.suggestions as ToolPayload[];
  assert.deepEqual(
    {
      id: entry?.id,
      status: entry?.status,
      author: entry?.author,
      asOf: entry?.asOf,
      blocks: entry?.blocks,
    },
    {
      id: suggested.suggestionId,
      status: "open",
      author: { kind: "agent", id: OWNER },
      asOf: suggested.asOf,
      blocks: [
        {
          blockId: second.id,
          op: { op: "replace_block", blockId: second.id, ifHash: second.hash, markdown: "second paragraph, revised" },
        },
        { blockId: third.id, op: { op: "delete_block", blockId: third.id, ifHash: third.hash } },
      ],
    },
    "the listing carries the ordered operations, the guard included, so a client can render them",
  );
  assert.equal((listed.suggestions as ToolPayload[]).length, 1, "one call stores one suggestion");
});

test("document_read with includeSuggestions marks the proposal as ins and del and leaves the draft alone", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: PROPOSAL_DOCUMENT }));
  const artifactId = String(created.artifactId);
  const { blocks, suggestionId } = await proposedOn(callTool, artifactId);
  const ids = [blocks[1], blocks[2], blocks[3]].map((block) => (block as ToolPayload).id);
  const marked = ok(await callTool("document_read", { artifactId, blockIds: ids, includeSuggestions: true }));
  const [first, second, third] = (marked.blocks as ToolPayload[]).map((block) => block.text);
  assert.equal(
    first,
    `first paragraph<ins s="${suggestionId}">inserted paragraph</ins>`,
    "an insert after a block appends its mark to that block",
  );
  assert.equal(
    second,
    `<ins s="${suggestionId}">second paragraph, revised</ins><del s="${suggestionId}">second paragraph</del>`,
    "a replace shows the proposal and the text it would replace",
  );
  assert.equal(third, `<del s="${suggestionId}">third paragraph</del>`, "a delete shows only the text it retires");
  const plain = ok(await callTool("document_read", { artifactId, blockIds: ids }));
  assert.deepEqual(
    (plain.blocks as ToolPayload[]).map((block) => block.text),
    ["first paragraph", "second paragraph", "third paragraph"],
    "without the flag the read is the draft, byte for byte",
  );
  assert.equal(textOf(workspace, artifactId), PROPOSAL_DOCUMENT, "rendering never writes the proposal into the draft");
  const outline = ok(await callTool("document_read", { artifactId }));
  assert.deepEqual(
    (outline.blocks as ToolPayload[]).map((block) => [block.kind, block.line]),
    [
      ["heading", 1],
      ["paragraph", 3],
      ["paragraph", 5],
      ["paragraph", 7],
    ],
    "the outline projection is untouched by a proposal",
  );
});

test("includeSuggestions leaves the outline and the line reads untouched", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: PROPOSAL_DOCUMENT }));
  const artifactId = String(created.artifactId);
  await proposedOn(callTool, artifactId);
  const plain = ok(await callTool("document_read", { artifactId }));
  const flagged = ok(await callTool("document_read", { artifactId, includeSuggestions: true }));
  assert.deepEqual(flagged, plain, "the outline projection has no mark to fold in");
  const lines = ok(await callTool("document_read", { artifactId, from: 3, to: 3, includeSuggestions: true }));
  assert.deepEqual(
    [lines.from, lines.to, lines.lines],
    [3, 3, ["first paragraph"]],
    "a line read answers the draft, never the proposal",
  );
});

test("accepting a suggestion applies its operations and ends the pending block it filled", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Spec", outline: [{ intent: "Scope" }] }));
  const artifactId = String(created.artifactId);
  const [scope] = created.pending as ToolPayload[];
  const blocks = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  const offered = ok(
    await callTool("document_suggest", {
      artifactId,
      ops: [
        {
          op: "replace_block",
          blockId: scope?.id,
          ifHash: blocks.find((block) => block.id === scope?.id)?.hash,
          markdown: "## Scope\n\nWhat this covers.",
        },
      ],
    }),
  );
  assert.equal(textOf(workspace, artifactId), `# Spec\n\n${PENDING_MARKER} Scope\n`, "the skeleton still waits");
  const decided = ok(
    await callTool("document_decide", {
      suggestionId: offered.suggestionId,
      verdict: "accept",
      asOf: offered.asOf,
    }),
  );
  assert.equal(decided.status, "accepted");
  const applied = decided.applied as ToolPayload;
  assert.equal(applied.seq, 1, "the accepted batch is one operation sequence");
  assert.deepEqual(applied.notices, [{ code: "pending_ended", ids: [scope?.id] }], "the filled section ends");
  assert.equal(
    textOf(workspace, artifactId),
    "# Spec\n\n## Scope\n\nWhat this covers.\n",
    "the draft now carries the proposed text",
  );
  assert.equal(workspace.operations.length, 1, "accept goes through the same operation log as an edit");
  const listed = ok(await callTool("document_suggestions", { artifactId, status: "open" }));
  assert.deepEqual(listed.suggestions, [], "an accepted suggestion is no longer open");
  assert.equal(
    (ok(await callTool("document_suggestions", { artifactId })).suggestions as ToolPayload[])[0]?.status,
    "accepted",
    "and it keeps its row with the new status",
  );
});

test("a guard that moved refuses the accepted proposal and leaves the draft and the suggestion untouched", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: PROPOSAL_DOCUMENT }));
  const artifactId = String(created.artifactId);
  const blocks = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  const second = blocks[2] as ToolPayload;
  const offered = ok(
    await callTool("document_suggest", {
      artifactId,
      ops: [{ op: "replace_block", blockId: second.id, ifHash: second.hash, markdown: "a proposal nobody wants" }],
    }),
  );
  const wrong = refused(
    await callTool("document_decide", { suggestionId: offered.suggestionId, verdict: "accept", asOf: "0".repeat(64) }),
    "concurrent_edit",
  );
  assert.equal(wrong.message, "stale_suggestion", "a digest that is not the basis decides nothing");
  assert.equal(workspace.suggestions[0]?.status, "open", "a wrong digest decides nothing");
  ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "someone-else-edited",
      ops: [{ op: "replace_block", blockId: second.id, ifHash: second.hash, markdown: "the owners own words" }],
    }),
  );
  const textAfterEdit = textOf(workspace, artifactId);
  const stale = refused(
    await callTool("document_decide", {
      suggestionId: offered.suggestionId,
      verdict: "accept",
      asOf: offered.asOf,
    }),
    "invalid_operation",
  );
  assert.equal(stale.message, "stale_block");
  assert.equal(stale.blockId, second.id, "the refusal names the block that moved");
  assert.equal(typeof stale.currentHash, "string", "and the guard the draft holds now");
  assert.equal(textOf(workspace, artifactId), textAfterEdit, "the refused accept wrote nothing");
  assert.equal(workspace.suggestions[0]?.status, "open", "and the suggestion stays decidable");
  assert.deepEqual(
    workspace.operations.map((row) => row.result),
    ["applied", "rejected"],
    "the stale accept left a refused row, never an applied one",
  );
});

test("rejecting or withdrawing a suggestion changes only its status", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: PROPOSAL_DOCUMENT }));
  const artifactId = String(created.artifactId);
  const blocks = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  const second = blocks[2] as ToolPayload;
  const propose = async (markdown: string): Promise<string> => {
    const suggested = ok(
      await callTool("document_suggest", {
        artifactId,
        ops: [{ op: "replace_block", blockId: second.id, ifHash: second.hash, markdown }],
      }),
    );
    return String(suggested.suggestionId);
  };
  const rejected = await propose("one proposal");
  const withdrawn = await propose("another proposal");
  const first = ok(await callTool("document_decide", { suggestionId: rejected, verdict: "reject" }));
  assert.deepEqual([first.suggestionId, first.status, first.applied], [rejected, "rejected", null]);
  const second2 = ok(await callTool("document_decide", { suggestionId: withdrawn, verdict: "withdraw" }));
  assert.deepEqual([second2.status, second2.applied], ["withdrawn", null]);
  assert.equal(textOf(workspace, artifactId), PROPOSAL_DOCUMENT, "the draft keeps its own text");
  assert.equal(seqOf(workspace, artifactId), 0, "and its sequence");
  assert.equal(workspace.operations.length, 0, "a decision without accept writes no operation");
  assert.deepEqual(
    workspace.suggestions.map((row) => row.status),
    ["rejected", "withdrawn"],
  );
  const decidedAgain = refused(
    await callTool("document_decide", { suggestionId: rejected, verdict: "accept" }),
    "validation",
  );
  assert.equal(decidedAgain.message, "suggestion_is_not_open");
  assert.equal(textOf(workspace, artifactId), PROPOSAL_DOCUMENT, "a second decision changes nothing");
});

test("a proposal that is not block operations, or carries no guard, is refused and stores nothing", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: PROPOSAL_DOCUMENT }));
  const artifactId = String(created.artifactId);
  const blocks = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  const second = blocks[2] as ToolPayload;
  const unguarded = await callTool("document_suggest", {
    artifactId,
    ops: [{ op: "replace_block", blockId: second.id, markdown: "no guard" }],
  });
  assert.equal(unguarded.isError, true, "a proposal without its guard is refused");
  assert.match(((unguarded.content ?? []) as { text?: string }[])[0]?.text ?? "", /ifHash/);
  const loose = await callTool("document_suggest", {
    artifactId,
    ops: [{ op: "replace_text", find: "second", replace: "second revision", ifHash: second.hash }],
  });
  assert.equal(loose.isError, true, "a text operation is not a block operation");
  assert.equal(workspace.suggestions.length, 0, "neither refusal stores a suggestion");
  assert.equal(textOf(workspace, artifactId), PROPOSAL_DOCUMENT, "and neither touches the draft");
  assert.equal(seqOf(workspace, artifactId), 0, "or its sequence");
});

const EXPORT_DOCUMENT = [
  "# Guide",
  "",
  "Intro paragraph.",
  "",
  `${PENDING_MARKER} Fill the gaps`,
  "",
  "## Steps",
  "",
  "- one",
  "- two",
  "",
  "1. first",
  "2. second",
  "",
  "```",
  "const value = 1;",
  "```",
  "",
  "> quoted line",
  "",
  "| name | value |",
  "| --- | --- |",
  "| one | 1 |",
  "",
].join("\n");

const failingPrinter = (error: HtmlPdfError): HtmlPdfPrinter => ({
  print: async () => {
    throw error;
  },
  stats: () => ({ active: 0, queued: 0, closed: false }),
  close: async () => undefined,
});

const tinyPdf = async (): Promise<Uint8Array> => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  return pdf.save();
};

const bytesOf = (payload: ToolPayload): Uint8Array =>
  new Uint8Array(Buffer.from(String(payload.bytesBase64), "base64"));

const sameBytes = (payload: ToolPayload, expected: Uint8Array): void => {
  assert.equal(payload.bytes, expected.length, "bytes counts the delivered bytes");
  assert.equal(payload.sha256, digestOf(expected), "sha256 digests the delivered bytes");
  assert.deepEqual(bytesOf(payload), expected, "bytesBase64 is exactly those bytes");
};

test("document_export answers the stored markdown with an unresolved pending block omitted", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Guide", text: EXPORT_DOCUMENT }));
  const artifactId = String(created.artifactId);
  const answer = ok(await callTool("document_export", { artifactId, format: "markdown" }));
  documentExportResponseSchema.parse(answer);
  const expected = EXPORT_DOCUMENT.replace(`${PENDING_MARKER} Fill the gaps\n\n`, "");
  sameBytes(answer, new TextEncoder().encode(expected));
  assert.deepEqual(
    [answer.artifactId, answer.name, answer.mime, answer.format, answer.notes],
    [artifactId, "guide.md", "text/markdown; charset=utf-8", "markdown", []],
  );
  assert.equal(new TextDecoder().decode(bytesOf(answer)), expected, "the draft text minus the skeleton block");
  const blocks = ok(await callTool("document_outline", { artifactId })).blocks as ToolPayload[];
  const pending = blocks.find((block) => block.kind === "pending") as ToolPayload;
  ok(
    await callTool("document_apply", {
      artifactId,
      baseSeq: seqOf(workspace, artifactId),
      idempotencyKey: "fill-the-gap",
      ops: [{ op: "replace_block", blockId: pending.id, ifHash: pending.hash, markdown: "Filled in." }],
    }),
  );
  const resolved = ok(await callTool("document_export", { artifactId, format: "markdown" }));
  assert.equal(
    new TextDecoder().decode(bytesOf(resolved)),
    textOf(workspace, artifactId),
    "a document with no pending block exports its draft exactly as stored",
  );
});

test("document_export renders plain text and one self-contained HTML document", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Guide", text: EXPORT_DOCUMENT }));
  const artifactId = String(created.artifactId);
  const plainAnswer = ok(await callTool("document_export", { artifactId, format: "text" }));
  const plain = new TextDecoder().decode(bytesOf(plainAnswer));
  assert.deepEqual([plainAnswer.name, plainAnswer.mime], ["guide.txt", "text/plain; charset=utf-8"]);
  for (const kept of [
    "Guide",
    "Intro paragraph.",
    "- one\n- two",
    "1. first\n2. second",
    "const value = 1;",
    "quoted line",
    "name | value",
  ])
    assert.equal(plain.includes(kept), true, `plain text keeps ${JSON.stringify(kept)}`);
  for (const dropped of [PENDING_MARKER, "[!pending]", "Fill the gaps", "#", "```", "| --- |"])
    assert.equal(plain.includes(dropped), false, `plain text drops ${JSON.stringify(dropped)}`);
  const htmlAnswer = ok(await callTool("document_export", { artifactId, format: "html" }));
  const html = new TextDecoder().decode(bytesOf(htmlAnswer));
  assert.deepEqual([htmlAnswer.name, htmlAnswer.mime], ["guide.html", "text/html; charset=utf-8"]);
  assert.equal(html.startsWith("<!doctype html>"), true, "the document opens with its doctype");
  for (const kept of [
    "<title>Guide</title>",
    "<h1>Guide</h1>",
    "<p>Intro paragraph.</p>",
    "<li>one</li>",
    "<table>",
    "<style>",
  ])
    assert.equal(html.includes(kept), true, `HTML keeps ${JSON.stringify(kept)}`);
  for (const dropped of ["[!pending]", "Fill the gaps", "<link", "<script", " src=", "http://", "https://"])
    assert.equal(html.includes(dropped), false, `HTML carries no ${JSON.stringify(dropped)}`);
});

test("document_export renders a Word file and a PDF with their own mime types", async () => {
  const workspace = fakeWorkspace();
  const printedHtml: string[] = [];
  const printer: HtmlPdfPrinter = {
    print: async (html) => {
      printedHtml.push(html);
      return { pdf: await tinyPdf(), durationMs: 1 };
    },
    stats: () => ({ active: 0, queued: 0, closed: false }),
    close: async () => undefined,
  };
  const { callTool } = await connect(workspace, WRITE_SCOPES, printer);
  const created = ok(await callTool("document_create", { title: "Guide", text: EXPORT_DOCUMENT }));
  const artifactId = String(created.artifactId);
  for (const [format, mime, magic, extension] of [
    ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "PK", "docx"],
    ["pdf", "application/pdf", "%PDF", "pdf"],
  ] as const) {
    const answer = ok(await callTool("document_export", { artifactId, format }));
    documentExportResponseSchema.parse(answer);
    assert.equal(answer.bytes, bytesOf(answer).length, "bytes counts the delivered bytes");
    assert.equal(answer.sha256, digestOf(bytesOf(answer)), "sha256 digests the delivered bytes");
    assert.deepEqual([answer.format, answer.mime, answer.name], [format, mime, `guide.${extension}`]);
    const bytes = bytesOf(answer);
    assert.equal(
      Buffer.from(bytes.slice(0, magic.length)).toString("latin1"),
      magic,
      `${format} carries its signature`,
    );
    if (format === "pdf") {
      const html = printedHtml[printedHtml.length - 1] ?? "";
      for (const kept of [
        '<h1 id="guide">Guide</h1>',
        "<p>Intro paragraph.</p>",
        "<li>one</li>",
        "<table>",
        "quoted line",
      ])
        assert.equal(html.includes(kept), true, `the printable document keeps ${JSON.stringify(kept)}`);
      for (const dropped of ["Fill the gaps", "[!pending]"])
        assert.equal(html.includes(dropped), false, `the printable document drops ${JSON.stringify(dropped)}`);
      assert.equal((await PDFDocument.load(bytes)).getPageCount(), 1, "the PDF is one parseable page");
    } else {
      const rendered = Buffer.from(bytes).toString("latin1");
      for (const entry of ["[Content_Types].xml", "word/document.xml"])
        assert.equal(rendered.includes(entry), true, `the Word file carries ${entry}`);
      assert.equal(rendered.startsWith("PK"), true, "the Word file is a zip container");
    }
  }
});

test("document_export maps print failures to typed refusals without a silent PDF", async () => {
  const workspace = fakeWorkspace();
  const created = ok(
    await connect(workspace).then(({ callTool }) => callTool("document_create", { title: "Guide", text: "# Guide\n" })),
  );
  const artifactId = String(created.artifactId);
  const cases: readonly [HtmlPdfError, string, string, Record<string, unknown>][] = [
    [
      new HtmlPdfError("input_too_large", "big html"),
      "too_large",
      "pdf_input_exceeds_limit",
      { maxBytes: 4 * 1024 * 1024 },
    ],
    [
      new HtmlPdfError("output_too_large", "big pdf"),
      "too_large",
      "pdf_output_exceeds_limit",
      { maxBytes: 32 * 1024 * 1024 },
    ],
    [new HtmlPdfError("busy", "busy"), "unavailable", "pdf_print_service_busy", {}],
    [new HtmlPdfError("timeout", "slow"), "unavailable", "pdf_print_timed_out", {}],
    [new HtmlPdfError("unavailable", "missing"), "unavailable", "pdf_print_service_unavailable", {}],
    [new HtmlPdfError("print_failed", "render"), "validation", "pdf_document_invalid", {}],
  ];
  for (const [error, code, reason, detail] of cases) {
    const { callTool } = await connect(workspace, WRITE_SCOPES, failingPrinter(error));
    const payload = refused(await callTool("document_export", { artifactId, format: "pdf" }), code);
    assert.equal(payload.message, reason);
    for (const [key, value] of Object.entries(detail)) assert.equal(payload[key], value);
  }
});

test("document_export refuses a format it does not render and a document above the artifact cap", async () => {
  const workspace = fakeWorkspace();
  const first = await connect(workspace);
  const created = ok(await first.callTool("document_create", { title: "Guide", text: EXPORT_DOCUMENT }));
  const artifactId = String(created.artifactId);
  const unknown = await first.callTool("document_export", { artifactId, format: "rtf" });
  assert.equal(unknown.isError, true, "a format outside the schema is refused");
  const refusalText = ((unknown.content ?? []) as { text?: string }[])[0]?.text ?? "";
  for (const format of ["markdown", "text", "html", "docx", "pdf"])
    assert.equal(refusalText.includes(format), true, `the refusal names ${format}`);
  (workspace.backend as unknown as { caps: typeof CAPS }).caps = { ...CAPS, maxArtifactBytes: 32 };
  const { callTool } = await connect(workspace);
  const tooLarge = refused(await callTool("document_export", { artifactId, format: "html" }), "too_large");
  assert.equal(tooLarge.message, "exported_document_exceeds_the_artifact_cap");
  assert.deepEqual([tooLarge.artifactId, tooLarge.maxBytes], [artifactId, 32]);
  assert.equal(Number(tooLarge.observedBytes) > 32, true, "the refusal names the size it observed");
  assert.equal(textOf(workspace, artifactId), EXPORT_DOCUMENT, "a refused export touches no draft");
  assert.equal(seqOf(workspace, artifactId), 0, "and writes no operation");
});

test("a second tab keeps its own draft, and the tab tools create, list, rename and reorder it", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: "# Title\n\nparagraph\n" }));
  const artifactId = String(created.artifactId);
  const listed = ok(await callTool("document_tabs", { artifactId }));
  assert.deepEqual(listed, {
    artifactId,
    tabs: [
      {
        tabId: "main",
        name: "Main",
        position: 0,
        publishedSeq: 0,
        currentRevisionId: (workspace.revisions[0] as FakeRevision).id,
      },
    ],
  });
  const second = ok(await callTool("document_tab_create", { artifactId, tabId: "b", name: "Second" }));
  assert.deepEqual(second, {
    tabId: "b",
    name: "Second",
    position: 1,
    publishedSeq: 0,
    currentRevisionId: null,
  });
  assert.equal(
    ok(await callTool("document_read", { artifactId, tabId: "b" })).blockCount,
    0,
    "a new tab holds no block",
  );
  const applied = ok(
    await callTool("document_apply", {
      artifactId,
      tabId: "b",
      baseSeq: 0,
      idempotencyKey: "tab-b-1",
      ops: [{ op: "append_blocks", text: "second tab body" }],
    }),
  );
  assert.equal(applied.tabId, "b", "the apply names the tab it wrote");
  assert.equal(applied.seq, 1);
  assert.equal(applied.published, true, "the first write publishes the tab's first revision");
  assert.equal(ok(await callTool("document_read", { artifactId })).seq, 0, "the main tab keeps sequence 0");
  const read = ok(await callTool("document_read", { artifactId, tabId: "b", from: 1 }));
  assert.match(String((read.lines as string[]).join("\n")), /second tab body/);
  const head = (ok(await callTool("document_tabs", { artifactId })).tabs as ToolPayload[]).find(
    (tab) => tab.tabId === "b",
  );
  assert.ok(head, "the published tab stays in the list");
  const renamed = ok(await callTool("document_tab_rename", { artifactId, tabId: "b", name: "  Body  " }));
  assert.deepEqual(renamed, { ...head, name: "Body" }, "a rename keeps the revision the first write published");
  assert.equal(ok(await callTool("document_read", { artifactId, tabId: "b" })).seq, 1, "a rename keeps the draft");
  const reordered = ok(await callTool("document_tab_reorder", { artifactId, tabIds: ["b", "main"] }));
  assert.deepEqual(
    (reordered.tabs as ToolPayload[]).map((tab) => [tab.tabId, tab.position]),
    [
      ["b", 0],
      ["main", 1],
    ],
  );
  assert.equal(
    ok(await callTool("document_read", { artifactId, tabId: "b" })).seq,
    1,
    "a reorder rewrites positions only",
  );
});

test("a tab tool refuses a repeated id, a malformed one, main, the last tab and a mismatched order", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: "# Title\n\nparagraph\n" }));
  const artifactId = String(created.artifactId);
  assert.equal(
    refused(await callTool("document_tab_create", { artifactId, tabId: "b", name: "   " }), "validation").message,
    "tab_name_invalid",
  );
  assert.equal(
    refused(await callTool("document_tab_create", { artifactId, tabId: "main", name: "Again" }), "validation").message,
    "tab_exists",
  );
  assert.equal(
    refused(await callTool("document_tab_rename", { artifactId, tabId: "gone", name: "Body" }), "validation").message,
    "unknown_tab",
  );
  assert.equal(
    refused(await callTool("document_tab_delete", { artifactId, tabId: "main" }), "validation").message,
    "main_tab_is_fixed",
  );
  assert.equal(
    refused(await callTool("document_tab_reorder", { artifactId, tabIds: ["main", "gone"] }), "validation").message,
    "tab_list_mismatch",
  );
  assert.equal(
    refused(await callTool("document_read", { artifactId, tabId: "gone" }), "validation").message,
    "unknown_tab",
  );
  const bad = await callTool("document_read", { artifactId, tabId: "B" });
  assert.equal(bad.isError ?? false, true, "a malformed tab id never reaches the store");
  assert.equal(workspace.tabs.length, 1, "every refusal leaves the one tab standing");
});

test("deleting a tab removes its draft and the revision objects it held, and publishing one tab leaves the other", async () => {
  const workspace = fakeWorkspace();
  const { callTool } = await connect(workspace);
  const created = ok(await callTool("document_create", { title: "Notes", text: "# Title\n\nparagraph\n" }));
  const artifactId = String(created.artifactId);
  ok(await callTool("document_tab_create", { artifactId, tabId: "b", name: "Second" }));
  const first = ok(
    await callTool("document_apply", {
      artifactId,
      tabId: "b",
      baseSeq: 0,
      idempotencyKey: "tab-b-1",
      ops: [{ op: "append_blocks", text: "second tab body" }],
    }),
  );
  assert.equal(first.published, true, "the first write publishes the tab's first revision");
  const second = ok(
    await callTool("document_apply", {
      artifactId,
      tabId: "b",
      baseSeq: 1,
      idempotencyKey: "tab-b-2",
      ops: [{ op: "append_blocks", text: "and a pending edit" }],
    }),
  );
  assert.equal(second.published, false, "later writes wait for the freeze threshold or an explicit publish");
  const published = ok(await callTool("document_publish", { artifactId, tabId: "b" }));
  assert.equal(published.tabId, "b");
  assert.equal(published.seqFrom, 2, "the tab publishes the pending sequence it held");
  assert.equal(published.seqTo, 2);
  assert.equal(workspace.artifacts.get(artifactId)?.publishedSeq, 0, "the artifact columns stay on main");
  const before = workspace.storage.driver.objects.size;
  const deleted = ok(await callTool("document_tab_delete", { artifactId, tabId: "b" }));
  assert.deepEqual(deleted, { artifactId, tabId: "b" });
  assert.equal(workspace.storage.driver.objects.size < before, true, "the tab's stored revision bytes go with it");
  refused(await callTool("document_read", { artifactId, tabId: "b" }), "validation");
  assert.deepEqual(
    (ok(await callTool("document_tabs", { artifactId })).tabs as ToolPayload[]).map((tab) => tab.tabId),
    ["main"],
  );
});
