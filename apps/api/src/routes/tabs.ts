import { Hono, type Context } from "hono";

import type { Database } from "../adapters/postgres/db/client.ts";
import type { ArtifactStore } from "../application/storage/artifact-store.ts";
import { editsDocumentInApp } from "@artiflow/domain/kinds";
import { drizzleDocumentStore } from "../adapters/postgres/documents-store.ts";
import {
  createTab,
  deleteTab,
  duplicateTab,
  isTabId,
  listDeletedTabs,
  recoverTab,
  reorderTabs,
  renameTab,
  uniqueCopyTabId,
  type DocumentFailure,
  type DocumentStore,
  type TabRecord,
  type TabTrashRecord,
} from "../application/documents/service.ts";
import type { createAuth } from "../auth.ts";
import type { DocRow } from "../adapters/postgres/document-access.ts";
import { docGateFor, editingSession, requireEditor } from "../http/document-gate.ts";

export type TabsOptions = {
  database: Database;
  auth: ReturnType<typeof createAuth>;
  store: ArtifactStore;
  publicOrigin: string;
  principal?: true;
  documentStore?: DocumentStore;
};

export type TabWire = {
  tabId: string;
  name: string;
  position: number;
  publishedSeq: number;
  currentRevisionId: string | null;
};

export type TabListWire = { artifactId: string; tabs: TabWire[] };

export const tabWire = (tab: TabRecord): TabWire => ({
  tabId: tab.tabId,
  name: tab.name,
  position: tab.position,
  publishedSeq: tab.publishedSeq,
  currentRevisionId: tab.currentRevisionId,
});

const statusOf = (failure: DocumentFailure): 400 | 404 | 409 | 500 => {
  if (failure.kind === "not_found") return 404;
  if (failure.kind === "concurrent_edit") return 409;
  if (failure.kind === "storage" || failure.kind === "error") return 500;
  return failure.reason === "unknown_tab" || failure.reason === "trash_missing"
    ? 404
    : failure.reason === "tab_exists" ||
        failure.reason === "main_tab_is_fixed" ||
        failure.reason === "last_tab_is_fixed" ||
        failure.reason === "tab_insert_raced" ||
        failure.reason === "tab_restore_raced"
      ? 409
      : 400;
};

export type TabTrashWire = {
  id: string;
  tabId: string;
  name: string;
  position: number;
  formatVersion: number;
  seq: number;
  deletedAt: string;
};

const trashWire = (entry: TabTrashRecord): TabTrashWire => ({
  id: entry.id,
  tabId: entry.tabId,
  name: entry.name,
  position: entry.position,
  formatVersion: entry.formatVersion,
  seq: entry.seq,
  deletedAt: entry.deletedAt.toISOString(),
});

export function createTabsApp(options: TabsOptions) {
  const db = options.database.db;
  const documents = options.documentStore ?? drizzleDocumentStore(options.database);
  const app = new Hono();
  const { sessionUserId, guard } = editingSession(options);
  const docGate = (c: Context) => docGateFor(c, db, sessionUserId);
  const requireMarkdown = (c: Context, row: DocRow): Response | null =>
    editsDocumentInApp(row.kind) ? null : c.json({ error: "wrong_kind" }, 409);

  app.get("/api/artifacts/:id/tabs", async (c) => {
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const tabs = ((await documents.readTabs?.(gate.row.id)) ?? [])
      .slice()
      .sort((left, right) => left.position - right.position || left.tabId.localeCompare(right.tabId));
    return c.json({ artifactId: gate.row.id, tabs: tabs.map(tabWire) } satisfies TabListWire);
  });

  app.post("/api/artifacts/:id/tabs", async (c) => {
    const rejected = guard(c);
    if (rejected) return rejected;
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const notEditor = requireEditor(c, gate.row);
    if (notEditor) return notEditor;
    const wrongKind = requireMarkdown(c, gate.row);
    if (wrongKind) return wrongKind;
    const body = (await c.req.json().catch(() => null)) as {
      tabId?: unknown;
      name?: unknown;
      position?: unknown;
    } | null;
    if (typeof body?.tabId !== "string" || !isTabId(body.tabId)) return c.json({ error: "tab_id_invalid" }, 400);
    if (body.position !== undefined && !Number.isSafeInteger(body.position))
      return c.json({ error: "tab_position_invalid" }, 400);
    const created = await createTab({
      store: documents,
      artifactId: gate.row.id,
      tabId: body.tabId,
      name: typeof body.name === "string" ? body.name : "",
      position: body.position as number | undefined,
    });
    if (!created.ok) return c.json({ error: created.reason }, statusOf(created));
    return c.json({ artifactId: gate.row.id, tab: tabWire(created.value) }, 201);
  });

  app.get("/api/artifacts/:id/tabs/trash", async (c) => {
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const notEditor = requireEditor(c, gate.row);
    if (notEditor) return notEditor;
    const wrongKind = requireMarkdown(c, gate.row);
    if (wrongKind) return wrongKind;
    const listed = await listDeletedTabs({ store: documents, artifactId: gate.row.id });
    if (!listed.ok) return c.json({ error: listed.reason }, statusOf(listed));
    return c.json({ artifactId: gate.row.id, tabs: listed.value.map(trashWire) });
  });

  app.post("/api/artifacts/:id/tabs/trash/:trashId/restore", async (c) => {
    const rejected = guard(c);
    if (rejected) return rejected;
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const notEditor = requireEditor(c, gate.row);
    if (notEditor) return notEditor;
    const wrongKind = requireMarkdown(c, gate.row);
    if (wrongKind) return wrongKind;
    const body = (await c.req.json().catch(() => null)) as {
      tabId?: unknown;
      name?: unknown;
      position?: unknown;
    } | null;
    if (body?.tabId !== undefined && typeof body.tabId !== "string") return c.json({ error: "tab_id_invalid" }, 400);
    if (body?.name !== undefined && typeof body.name !== "string") return c.json({ error: "tab_name_invalid" }, 400);
    if (body?.position !== undefined && !Number.isSafeInteger(body.position))
      return c.json({ error: "tab_position_invalid" }, 400);
    const trashId = c.req.param("trashId") ?? "";
    if (trashId.length === 0) return c.json({ error: "trash_missing" }, 404);
    const recovered = await recoverTab({
      store: documents,
      artifactId: gate.row.id,
      trashId,
      ...(body?.tabId === undefined ? {} : { tabId: body.tabId as string }),
      ...(body?.name === undefined ? {} : { name: body.name as string }),
      ...(body?.position === undefined ? {} : { position: body.position as number }),
    });
    if (!recovered.ok) return c.json({ error: recovered.reason }, statusOf(recovered));
    return c.json({ artifactId: gate.row.id, tab: tabWire(recovered.value) }, 201);
  });

  app.post("/api/artifacts/:id/tabs/:tabId/duplicate", async (c) => {
    const rejected = guard(c);
    if (rejected) return rejected;
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const notEditor = requireEditor(c, gate.row);
    if (notEditor) return notEditor;
    const wrongKind = requireMarkdown(c, gate.row);
    if (wrongKind) return wrongKind;
    const sourceTabId = c.req.param("tabId") ?? "";
    if (!isTabId(sourceTabId)) return c.json({ error: "tab_id_invalid" }, 400);
    const body = (await c.req.json().catch(() => null)) as {
      tabId?: unknown;
      name?: unknown;
      position?: unknown;
    } | null;
    const tabs = (await documents.readTabs?.(gate.row.id)) ?? [];
    const source = tabs.find((tab) => tab.tabId === sourceTabId);
    if (source === undefined) return c.json({ error: "unknown_tab" }, 404);
    const taken = new Set(tabs.map((tab) => tab.tabId));
    const tabId = body?.tabId === undefined ? uniqueCopyTabId(sourceTabId, taken) : body.tabId;
    if (typeof tabId !== "string" || !isTabId(tabId)) return c.json({ error: "tab_id_invalid" }, 400);
    if (body?.position !== undefined && !Number.isSafeInteger(body.position))
      return c.json({ error: "tab_position_invalid" }, 400);
    const baseName = source.name.trim() === "" ? sourceTabId : source.name.trim();
    const defaultName = `${baseName} copy`.slice(0, 64).trim();
    const name = body?.name === undefined ? defaultName : typeof body.name === "string" ? body.name : "";
    const created = await duplicateTab({
      store: documents,
      artifactId: gate.row.id,
      sourceTabId,
      tabId,
      name,
      ...(body?.position === undefined ? {} : { position: body.position as number }),
    });
    if (!created.ok) return c.json({ error: created.reason }, statusOf(created));
    return c.json({ artifactId: gate.row.id, tab: tabWire(created.value.tab), sourceTabId }, 201);
  });

  app.patch("/api/artifacts/:id/tabs/:tabId", async (c) => {
    const rejected = guard(c);
    if (rejected) return rejected;
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const notEditor = requireEditor(c, gate.row);
    if (notEditor) return notEditor;
    const wrongKind = requireMarkdown(c, gate.row);
    if (wrongKind) return wrongKind;
    const tabId = c.req.param("tabId") ?? "";
    if (!isTabId(tabId)) return c.json({ error: "tab_id_invalid" }, 400);
    const body = (await c.req.json().catch(() => null)) as { name?: unknown } | null;
    const renamed = await renameTab({
      store: documents,
      artifactId: gate.row.id,
      tabId,
      name: typeof body?.name === "string" ? body.name : "",
    });
    if (!renamed.ok) return c.json({ error: renamed.reason }, statusOf(renamed));
    return c.json({ artifactId: gate.row.id, tab: tabWire(renamed.value) });
  });

  app.put("/api/artifacts/:id/tabs/order", async (c) => {
    const rejected = guard(c);
    if (rejected) return rejected;
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const notEditor = requireEditor(c, gate.row);
    if (notEditor) return notEditor;
    const wrongKind = requireMarkdown(c, gate.row);
    if (wrongKind) return wrongKind;
    const body = (await c.req.json().catch(() => null)) as { tabIds?: unknown } | null;
    const tabIds = body?.tabIds;
    if (!Array.isArray(tabIds) || tabIds.some((entry) => !isTabId(entry)))
      return c.json({ error: "tab_list_mismatch" }, 400);
    const reordered = await reorderTabs({
      store: documents,
      artifactId: gate.row.id,
      tabIds: tabIds as string[],
    });
    if (!reordered.ok) return c.json({ error: reordered.reason }, statusOf(reordered));
    return c.json({ artifactId: gate.row.id, tabs: reordered.value.map(tabWire) } satisfies TabListWire);
  });

  app.delete("/api/artifacts/:id/tabs/:tabId", async (c) => {
    const rejected = guard(c);
    if (rejected) return rejected;
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const notEditor = requireEditor(c, gate.row);
    if (notEditor) return notEditor;
    const wrongKind = requireMarkdown(c, gate.row);
    if (wrongKind) return wrongKind;
    const tabId = c.req.param("tabId") ?? "";
    if (!isTabId(tabId)) return c.json({ error: "tab_id_invalid" }, 400);
    const deleted = await deleteTab({
      store: documents,
      artifactStore: options.store,
      artifactId: gate.row.id,
      tabId,
    });
    if (!deleted.ok) return c.json({ error: deleted.reason }, statusOf(deleted));
    return c.json({ artifactId: gate.row.id, tabId: deleted.value.tabId });
  });

  return app;
}
