import { Hono, type Context } from "hono";

import type { Database } from "../adapters/postgres/db/client.ts";
import { artifactStoreFor } from "../adapters/storage/s3.ts";
import type { Storage } from "../adapters/storage/client.ts";
import { editsDocumentInApp } from "@artiflow/domain/kinds";
import { drizzleDocumentStore } from "../adapters/postgres/documents-store.ts";
import {
  createTab,
  deleteTab,
  isTabId,
  reorderTabs,
  renameTab,
  type DocumentFailure,
  type DocumentStore,
  type TabRecord,
} from "../domain/documents/service.ts";
import type { createAuth } from "../auth.ts";
import { docGateFor, editingSession, requireEditor, type DocRow } from "./editing.ts";

export type TabsOptions = {
  database: Database;
  auth: ReturnType<typeof createAuth>;
  storage: Storage;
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
  return failure.reason === "unknown_tab"
    ? 404
    : failure.reason === "tab_exists" ||
        failure.reason === "main_tab_is_fixed" ||
        failure.reason === "last_tab_is_fixed"
      ? 409
      : 400;
};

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
      artifactStore: artifactStoreFor(options.storage),
      artifactId: gate.row.id,
      tabId,
    });
    if (!deleted.ok) return c.json({ error: deleted.reason }, statusOf(deleted));
    return c.json({ artifactId: gate.row.id, tabId: deleted.value.tabId });
  });

  return app;
}
