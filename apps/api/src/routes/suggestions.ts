import { Hono, type Context } from "hono";
import { and, eq } from "drizzle-orm";
import { PENDING_KIND, blockHash, pendingIntent } from "@artiflow/domain/document-blocks";
import { editsDocumentInApp } from "@artiflow/domain/kinds";
import { documentBlocks, type DocumentOperation } from "@artiflow/domain/document-operations";
import { parseDocumentFormatVersion, readRevisionBytes } from "@artiflow/domain/doc-readers";

import type { Database } from "../adapters/postgres/db/client.ts";
import type { ArtifactStore } from "../domain/storage/artifact-store.ts";
import {
  artifacts,
  artifactRevisions,
  DOCUMENT_SUGGESTION_STATUSES,
  generationSessions,
} from "../adapters/postgres/db/artifact-schema.ts";
import { drizzleDocumentStore } from "../adapters/postgres/documents-store.ts";
import { postgresGenerationPorts } from "../adapters/postgres/generation-service.ts";
import { readGenerationLiveSnapshot } from "../domain/generation/live.ts";
import type { GenerationPorts } from "../domain/generation/service.ts";
import { revisionRow } from "../domain/revisions.ts";
import {
  decideSuggestion,
  ensureBlocks,
  listSuggestions,
  MAIN_TAB_ID,
  textAt,
  type DocumentStore,
  type ListedSuggestion,
  type SuggestionStatus,
  type SuggestionVerdict,
  type TabRecord,
} from "../domain/documents/service.ts";
import { docV2OperationApplier } from "../domain/documents/doc-v2-persistence.ts";
import type { createAuth } from "../auth.ts";
import { canEdit, docGateFor, editingSession, requireEditor, tabIdFromBody, tabIdFromQuery } from "./editing.ts";

export type SuggestionsOptions = {
  database: Database;
  auth: ReturnType<typeof createAuth>;
  store: ArtifactStore;
  publicOrigin: string;
  principal?: true;
  documentStore?: DocumentStore;
  generationPorts?: GenerationPorts;
};

export type SuggestionBlockWire = { blockId: string; op: DocumentOperation };

export type SuggestionWire = {
  id: string;
  status: SuggestionStatus;
  authorKind: string;
  authorId: string;
  createdAt: string;
  asOf: string;
  blocks: SuggestionBlockWire[];
};

export type SuggestionListWire = { artifactId: string; suggestions: SuggestionWire[] };

export type BlockSuggestionWire = {
  id: string;
  op: string;
  markdown?: string;
  placement?: "before" | "after";
};

export type DocumentViewBlockWire = {
  id: string;
  kind: string;
  line: number;
  endLine: number;
  hash: string;
  rev: number;
  text: string;
  truncated?: true;
  intent?: string;
  suggestion?: BlockSuggestionWire;
};

export type DocumentViewWire = {
  artifactId: string;
  seq: number;
  kind: string;
  blocks: DocumentViewBlockWire[];
};

const VERDICTS: readonly SuggestionVerdict[] = ["accept", "reject", "withdraw"];

export const MAX_BLOCK_TEXT = 2_000;

type BlockTextView = { text: string; truncated?: true };

const blockTextView = (lines: readonly string[], line: number, endLine: number): BlockTextView => {
  const start = Math.max(0, line - 1);
  const end = Math.max(start + 1, endLine);
  const text = lines.slice(start, end).join("\n");
  if (text.length <= MAX_BLOCK_TEXT) return { text };
  return { text: text.slice(0, MAX_BLOCK_TEXT), truncated: true };
};

const markdownOf = (op: DocumentOperation): string | undefined => {
  const candidate = (op as { markdown?: unknown }).markdown;
  return typeof candidate === "string" ? candidate : undefined;
};

const placementOf = (op: DocumentOperation): "before" | "after" | undefined => {
  if (op.op !== "insert_blocks") return undefined;
  const after = (op as { afterBlockId?: unknown }).afterBlockId;
  return typeof after === "string" ? "after" : "before";
};

export const suggestionWire = (row: ListedSuggestion): SuggestionWire => ({
  id: row.id,
  status: row.status,
  authorKind: row.authorKind,
  authorId: row.authorId,
  createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
  asOf: row.asOf,
  blocks: [...row.ops]
    .sort((left, right) => left.opIndex - right.opIndex)
    .map((entry) => ({ blockId: entry.blockId, op: entry.op })),
});

const blockSuggestionOf = (rows: readonly ListedSuggestion[]): Map<string, BlockSuggestionWire> => {
  const byBlock = new Map<string, BlockSuggestionWire>();
  for (const row of rows) {
    const ops = [...row.ops].sort((left, right) => left.opIndex - right.opIndex);
    for (const entry of ops) {
      if (byBlock.has(entry.blockId)) continue;
      const markdown = markdownOf(entry.op);
      const placement = placementOf(entry.op);
      byBlock.set(entry.blockId, {
        id: row.id,
        op: entry.op.op,
        ...(markdown === undefined ? {} : { markdown }),
        ...(placement === undefined ? {} : { placement }),
      });
    }
  }
  return byBlock;
};

export function createSuggestionsApp(options: SuggestionsOptions) {
  const db = options.database.db;
  const documents = options.documentStore ?? drizzleDocumentStore(options.database);
  const generationPorts =
    options.generationPorts ??
    ({
      ...postgresGenerationPorts({ database: options.database, artifactStore: options.store }),
      documents,
    } satisfies GenerationPorts);
  const app = new Hono();
  const { sessionUserId, guard } = editingSession(options);
  const docGate = (c: Context) => docGateFor(c, db, sessionUserId);
  const requireMarkdown = (c: Context, kind: string): Response | null =>
    editsDocumentInApp(kind) ? null : c.json({ error: "wrong_kind" }, 409);
  const tabRowOf = async (artifactId: string, tabId: string): Promise<TabRecord | null> =>
    ((await documents.readTabs?.(artifactId)) ?? []).find((tab) => tab.tabId === tabId) ?? null;
  const requireTab = async (c: Context, artifactId: string, tabId: string): Promise<Response | null> => {
    if (tabId === MAIN_TAB_ID) return null;
    return (await tabRowOf(artifactId, tabId)) === null ? c.json({ error: "unknown_tab" }, 404) : null;
  };
  const sessionExistsAt = async (artifactId: string, ownerId: string, tabId: string): Promise<boolean> => {
    const rows = await db
      .select({
        id: generationSessions.id,
        artifactId: generationSessions.artifactId,
        tabId: generationSessions.tabId,
        ownerId: generationSessions.ownerId,
      })
      .from(generationSessions)
      .where(
        and(
          eq(generationSessions.artifactId, artifactId),
          eq(generationSessions.tabId, tabId),
          eq(generationSessions.ownerId, ownerId),
        ),
      )
      .limit(1);
    const row = rows[0];
    return (
      row !== undefined &&
      typeof row.id === "string" &&
      row.id.length > 0 &&
      row.artifactId === artifactId &&
      row.tabId === tabId &&
      row.ownerId === ownerId
    );
  };
  const publishedSince = async (artifactId: string, since: string): Promise<boolean> => {
    const rows = await db
      .select({ createdAt: artifactRevisions.createdAt })
      .from(artifacts)
      .innerJoin(artifactRevisions, eq(artifactRevisions.id, artifacts.currentRevisionId))
      .where(eq(artifacts.id, artifactId))
      .limit(1);
    const row = rows[0];
    if (row === undefined) return false;
    return new Date(row.createdAt).getTime() > Date.parse(since);
  };
  const publishedDocumentViewOf = async (input: {
    artifactId: string;
    kind: string;
    publishedSeq: number;
    revision: {
      id: string | null;
      number: number | null;
      storageKey: string | null;
      sha256: string | null;
      formatVersion?: number | null;
    };
  }): Promise<
    { ok: true; view: DocumentViewWire } | { ok: false; status: 409 | 500; error: string; formatVersion?: unknown }
  > => {
    const { revision } = input;
    if (revision.id === null || revision.storageKey === null || revision.sha256 === null)
      return { ok: false, status: 500, error: "artifact_unavailable" };
    const parsed = parseDocumentFormatVersion(revision.formatVersion ?? 1);
    if (!parsed.ok)
      return {
        ok: false,
        status: 409,
        error: "unsupported_document_version",
        ...(parsed.error.formatVersion === undefined ? {} : { formatVersion: parsed.error.formatVersion }),
      };
    const read = await options.store.getRevision(revision.storageKey, revision.sha256);
    if (!read.ok) return { ok: false, status: 500, error: "artifact_unavailable" };
    const decoded = readRevisionBytes(read.value.bytes, parsed.value);
    if (!decoded.ok)
      return decoded.error.code === "unsupported_document_version"
        ? { ok: false, status: 409, error: "unsupported_document_version" }
        : { ok: false, status: 500, error: "artifact_unavailable" };
    if (decoded.value.formatVersion !== 1)
      return {
        ok: false,
        status: 409,
        error: "version_mismatch",
        formatVersion: decoded.value.formatVersion,
      };
    const lines = decoded.value.text.split("\n");
    return {
      ok: true,
      view: {
        artifactId: input.artifactId,
        seq: input.publishedSeq,
        kind: input.kind,
        blocks: documentBlocks(decoded.value.text).map((block) => {
          const intent = pendingIntent(block.content);
          return {
            id: block.id,
            kind: intent === undefined ? block.kind : PENDING_KIND,
            line: block.line,
            endLine: block.endLine,
            hash: blockHash(block.content),
            rev: revision.number ?? 0,
            ...blockTextView(lines, block.line, block.endLine),
            ...(intent === undefined ? {} : { intent }),
          } satisfies DocumentViewBlockWire;
        }),
      },
    };
  };

  app.get("/api/artifacts/:id/suggestions", async (c) => {
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const raw = c.req.query("status");
    if (raw !== undefined && !(DOCUMENT_SUGGESTION_STATUSES as readonly string[]).includes(raw))
      return c.json({ error: "unknown_suggestion_status" }, 400);
    const tabId = tabIdFromQuery(c);
    if (tabId === null) return c.json({ error: "tab_id_invalid" }, 400);
    const noTab = await requireTab(c, gate.row.id, tabId);
    if (noTab) return noTab;
    const listed = await listSuggestions({
      store: documents,
      artifactId: gate.row.id,
      status: raw as SuggestionStatus | undefined,
      tabId,
    });
    if (!listed.ok) return c.json({ error: listed.reason }, listed.kind === "not_found" ? 404 : 500);
    return c.json({
      artifactId: gate.row.id,
      suggestions: listed.value.map(suggestionWire),
    } satisfies SuggestionListWire);
  });

  app.get("/api/artifacts/:id/document-view", async (c) => {
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const { row } = gate;
    const wrongKind = requireMarkdown(c, row.kind);
    if (wrongKind) return wrongKind;
    const tabId = tabIdFromQuery(c);
    if (tabId === null) return c.json({ error: "tab_id_invalid" }, 400);
    const noTab = await requireTab(c, row.id, tabId);
    if (noTab) return noTab;
    const tab = tabId === MAIN_TAB_ID ? null : await tabRowOf(row.id, tabId);
    const publishedSeq = tabId === MAIN_TAB_ID ? row.publishedSeq : (tab?.publishedSeq ?? 0);
    if (!canEdit(row) && (await sessionExistsAt(row.id, row.ownerId, tabId))) {
      const live = await readGenerationLiveSnapshot(generationPorts, {
        artifactOwnerId: row.ownerId,
        artifactId: row.id,
        tabId,
      });
      if (
        !live.ok ||
        live.value.shareable === null ||
        live.value.shareable.kind !== "markdown" ||
        live.value.generation === null
      )
        return c.json({ error: "generation_shareable_unavailable" }, 409);
      const generation = live.value.generation;
      if (generation.status !== "active") {
        const since = generation.closedAt ?? generation.updatedAt;
        if (await publishedSince(row.id, since)) {
          let revision: {
            id: string | null;
            number: number | null;
            storageKey: string | null;
            sha256: string | null;
            formatVersion?: number | null;
          } = {
            id: row.revisionId,
            number: row.revisionNumber,
            storageKey: row.storageKey,
            sha256: row.sha256,
          };
          if (tabId !== MAIN_TAB_ID) {
            const head =
              tab?.currentRevisionId === null || tab === null
                ? undefined
                : await revisionRow(db, row.id, tab.currentRevisionId);
            revision =
              head === undefined
                ? { id: null, number: null, storageKey: null, sha256: null }
                : {
                    id: head.id,
                    number: head.revisionNumber,
                    storageKey: head.storageKey,
                    sha256: head.sha256,
                    formatVersion: head.formatVersion,
                  };
          }
          const publishedView = await publishedDocumentViewOf({
            artifactId: row.id,
            kind: row.kind,
            publishedSeq,
            revision,
          });
          if (!publishedView.ok)
            return c.json(
              {
                error: publishedView.error,
                ...(publishedView.formatVersion === undefined ? {} : { formatVersion: publishedView.formatVersion }),
              },
              publishedView.status,
            );
          return c.json(publishedView.view);
        }
      }
      const open = await listSuggestions({ store: documents, artifactId: row.id, status: "open", tabId });
      if (!open.ok) return c.json({ error: open.reason }, 500);
      const byBlock = blockSuggestionOf(open.value);
      const shareable = live.value.shareable;
      if (shareable === null || shareable.kind !== "markdown")
        return c.json({ error: "generation_shareable_unavailable" }, 409);
      const lines = shareable.text.split("\n");
      return c.json({
        artifactId: row.id,
        seq: publishedSeq,
        kind: row.kind,
        blocks: [...shareable.blocks]
          .sort((left, right) => left.ordinal - right.ordinal)
          .map((block) => {
            const start = Math.max(0, block.line - 1);
            const end = Math.max(start + 1, block.endLine);
            const intent = pendingIntent(lines.slice(start, end).join("\n"));
            const suggestion = byBlock.get(block.blockId);
            return {
              id: block.blockId,
              kind: intent === undefined ? block.kind : PENDING_KIND,
              line: block.line,
              endLine: block.endLine,
              hash: block.hash,
              rev: block.rev ?? 0,
              ...blockTextView(lines, block.line, block.endLine),
              ...(intent === undefined ? {} : { intent }),
              ...(suggestion === undefined ? {} : { suggestion }),
            } satisfies DocumentViewBlockWire;
          }),
      } satisfies DocumentViewWire);
    }
    const indexed = await ensureBlocks({ store: documents, artifactId: row.id, tabId });
    if (!indexed.ok) {
      if (indexed.reason === "unsupported_document_version")
        return c.json(
          {
            error: "unsupported_document_version",
            ...(indexed.formatVersion === undefined ? {} : { formatVersion: indexed.formatVersion }),
          },
          409,
        );
      if (indexed.reason === "version_mismatch")
        return c.json(
          {
            error: "version_mismatch",
            expectedFormatVersion: indexed.expectedFormatVersion ?? 1,
            actualFormatVersion: indexed.actualFormatVersion ?? 2,
          },
          409,
        );
      return c.json({ error: indexed.reason }, indexed.kind === "not_found" ? 404 : 409);
    }
    const open = await listSuggestions({ store: documents, artifactId: row.id, status: "open", tabId });
    if (!open.ok) return c.json({ error: open.reason }, 500);
    const byBlock = blockSuggestionOf(open.value);
    const draft = await documents.readDraft(row.id, tabId);
    const sourceSeq = draft === null ? publishedSeq : draft.seq;
    const resolved = await textAt({
      store: documents,
      artifactStore: options.store,
      artifactId: row.id,
      seq: sourceSeq,
      tabId,
      applyDocV2Operations: docV2OperationApplier,
    });
    if (!resolved.ok) {
      if (resolved.reason === "unsupported_document_version")
        return c.json(
          {
            error: "unsupported_document_version",
            ...(resolved.formatVersion === undefined ? {} : { formatVersion: resolved.formatVersion }),
          },
          409,
        );
      return c.json({ error: "artifact_unavailable" }, 500);
    }
    if ("doc" in resolved.value)
      return c.json({ error: "version_mismatch", expectedFormatVersion: 1, actualFormatVersion: 2 }, 409);
    const lines = resolved.value.text.split("\n");
    return c.json({
      artifactId: row.id,
      seq: sourceSeq,
      kind: row.kind,
      blocks: indexed.value
        .filter((block) => block.deletedAt === null)
        .sort((left, right) => left.ordinal - right.ordinal)
        .map((block) => {
          const suggestion = byBlock.get(block.blockId);
          const intent = block.meta?.intent;
          return {
            id: block.blockId,
            kind: block.kind,
            line: block.line,
            endLine: block.endLine,
            hash: block.hash,
            rev: block.rev,
            ...blockTextView(lines, block.line, block.endLine),
            ...(intent === undefined ? {} : { intent }),
            ...(suggestion === undefined ? {} : { suggestion }),
          } satisfies DocumentViewBlockWire;
        }),
    } satisfies DocumentViewWire);
  });

  app.post("/api/artifacts/:id/suggestions/:suggestionId/decide", async (c) => {
    const rejected = guard(c);
    if (rejected) return rejected;
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const { userId, row } = gate;
    const notEditor = requireEditor(c, row);
    if (notEditor) return notEditor;
    const suggestionId = c.req.param("suggestionId") ?? "";
    const body = (await c.req.json().catch(() => null)) as {
      verdict?: unknown;
      asOf?: unknown;
      tabId?: unknown;
    } | null;
    const tabId = tabIdFromBody(body);
    if (tabId === null) return c.json({ error: "tab_id_invalid" }, 400);
    const noTab = await requireTab(c, row.id, tabId);
    if (noTab) return noTab;
    const seen = suggestionId === "" ? null : await documents.readSuggestion?.(suggestionId);
    if (seen === null || seen === undefined || seen.artifactId !== row.id)
      return c.json({ error: "suggestion_not_found" }, 404);
    if ((seen.tabId ?? MAIN_TAB_ID) !== tabId) return c.json({ error: "unknown_tab" }, 404);
    const verdict = body?.verdict;
    if (typeof verdict !== "string" || !(VERDICTS as readonly string[]).includes(verdict))
      return c.json({ error: "verdict_invalid" }, 400);
    if (body?.asOf !== undefined && typeof body.asOf !== "string") return c.json({ error: "as_of_invalid" }, 400);
    const decided = await decideSuggestion({
      store: documents,
      artifactStore: options.store,
      suggestionId,
      verdict: verdict as SuggestionVerdict,
      asOf: body?.asOf as string | undefined,
      authorKind: "person",
      authorId: userId,
    });
    if (!decided.ok) {
      if (decided.kind === "not_found") return c.json({ error: "suggestion_not_found" }, 404);
      if (decided.reason === "suggestion_is_not_open" || decided.reason === "suggestion_already_decided")
        return c.json({ error: "suggestion_is_not_open" }, 409);
      if (decided.reason === "stale_suggestion") return c.json({ error: "stale_suggestion" }, 409);
      if (decided.reason === "stale_block")
        return c.json(
          {
            error: "stale_block",
            ...(decided.blockId === undefined ? {} : { blockId: decided.blockId }),
            ...(decided.currentHash === undefined ? {} : { currentHash: decided.currentHash }),
            ...(decided.currentRev === undefined ? {} : { currentRev: decided.currentRev }),
          },
          409,
        );
      if (decided.kind === "operation_rejected" || decided.kind === "concurrent_edit")
        return c.json(
          {
            error: decided.reason,
            ...(decided.currentSeq === undefined ? {} : { currentSeq: decided.currentSeq }),
            ...(decided.blockId === undefined ? {} : { blockId: decided.blockId }),
            ...(decided.expectedFormatVersion === undefined
              ? {}
              : { expectedFormatVersion: decided.expectedFormatVersion }),
            ...(decided.actualFormatVersion === undefined ? {} : { actualFormatVersion: decided.actualFormatVersion }),
          },
          409,
        );
      return c.json({ error: decided.reason }, 400);
    }
    const decidedRow = (await documents.readSuggestion?.(suggestionId)) ?? seen;
    const applied = decided.value.applied;
    return c.json({
      artifactId: row.id,
      suggestion: suggestionWire({ ...decidedRow, status: decided.value.status }),
      applied:
        applied === null
          ? null
          : {
              seq: applied.seq,
              blocks: applied.blocks,
              deletedBlocks: applied.deletedBlocks,
              notices: applied.notices,
            },
    });
  });

  return app;
}
