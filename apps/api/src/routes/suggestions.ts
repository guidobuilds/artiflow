import { Hono, type Context } from "hono";

import type { Database } from "../adapters/postgres/db/client.ts";
import { artifactStoreFor } from "../adapters/storage/s3.ts";
import type { Storage } from "../adapters/storage/client.ts";
import { DOCUMENT_SUGGESTION_STATUSES } from "../adapters/postgres/db/artifact-schema.ts";
import { editsDocumentInApp } from "@artiflow/domain/kinds";
import type { DocumentOperation } from "@artiflow/domain/document-operations";
import { drizzleDocumentStore } from "../adapters/postgres/documents-store.ts";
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
import type { createAuth } from "../auth.ts";
import { docGateFor, editingSession, requireEditor, tabIdFromBody, tabIdFromQuery } from "./editing.ts";

export type SuggestionsOptions = {
  database: Database;
  auth: ReturnType<typeof createAuth>;
  storage: Storage;
  publicOrigin: string;
  principal?: true;
  documentStore?: DocumentStore;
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
    const indexed = await ensureBlocks({ store: documents, artifactId: row.id, tabId });
    if (!indexed.ok) return c.json({ error: indexed.reason }, indexed.kind === "not_found" ? 404 : 409);
    const open = await listSuggestions({ store: documents, artifactId: row.id, status: "open", tabId });
    if (!open.ok) return c.json({ error: open.reason }, 500);
    const byBlock = blockSuggestionOf(open.value);
    const draft = await documents.readDraft(row.id, tabId);
    const publishedSeq =
      tabId === MAIN_TAB_ID ? row.publishedSeq : ((await tabRowOf(row.id, tabId))?.publishedSeq ?? 0);
    const sourceSeq = draft === null ? publishedSeq : draft.seq;
    const resolved = await textAt({
      store: documents,
      artifactStore: artifactStoreFor(options.storage),
      artifactId: row.id,
      seq: sourceSeq,
      tabId,
    });
    if (!resolved.ok) return c.json({ error: "artifact_unavailable" }, 500);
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
      artifactStore: artifactStoreFor(options.storage),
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
