import { Hono, type Context } from "hono";

import {
  documentExportExtension,
  documentExportFormatSchema,
  documentExportMime,
  type DocumentExportFormat,
} from "@artiflow/contracts/document";
import {
  docImageDigests,
  exportableDocState,
  redactDocExternalRefs,
  renderDocDocx,
  renderDocExportHtml,
  renderDocMarkdown,
  renderDocPlainText,
  selectDocState,
} from "@artiflow/domain/doc-export";
import { docNodeOwnerMap } from "@artiflow/domain/doc-navigation";
import { editsDocumentInApp } from "@artiflow/domain/kinds";
import { validateDocState, type DocState } from "@artiflow/domain/doc";
import { parseDocumentFormatVersion, readRevisionBytes } from "@artiflow/domain/doc-readers";

import { drizzleDocumentStore } from "../adapters/postgres/documents-store.ts";
import { createPrintClient, type HtmlPdfPrinter } from "../adapters/print/client.ts";
import { dataUrlOf, pdfFailureOf, renderDocumentPdf } from "../adapters/print/document-pdf.ts";
import { MAIN_TAB_ID, type TabRecord } from "../application/documents/service.ts";
import { revisionRow } from "../application/revisions.ts";
import type { DocRow } from "../adapters/postgres/document-access.ts";
import { docGateFor, editingSession, maxBytes } from "../http/document-gate.ts";
import type { EditingOptions } from "./editing.ts";
import { deliverableAsset } from "../adapters/postgres/asset-access.ts";
import { readGenerationPlanForTab } from "../adapters/postgres/public-links.ts";
import { publicDocumentOf } from "../application/public-links/projection.ts";

const READ_ACCESS = new Set(["owner", "editor", "reader"]);

const canRead = (row: DocRow): boolean => READ_ACCESS.has(row.access);

const tabIdOfQuery = (raw: string | undefined): string | null => {
  if (raw === undefined || raw.length === 0) return MAIN_TAB_ID;
  return /^[a-z0-9][a-z0-9_-]{0,31}$/.test(raw) ? raw : null;
};

const LANG_RE = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/;

const langOfRequest = (c: Context): string | undefined => {
  const query = c.req.query("lang");
  if (query !== undefined) return LANG_RE.test(query) ? query : undefined;
  const header = c.req.header("accept-language");
  if (header === undefined) return undefined;
  const first = header.split(",")[0]?.split(";")[0]?.trim() ?? "";
  return LANG_RE.test(first) ? first : undefined;
};

type SelectionQuery = { present: false } | { present: true; ids: string[] } | { present: true; invalid: true };

const selectionOfQuery = (raw: string | undefined): SelectionQuery => {
  if (raw === undefined) return { present: false };
  const ids = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (ids.length === 0 || ids.some((id) => !/^[A-Za-z0-9_.:-]{1,128}$/.test(id)))
    return { present: true, invalid: true };
  return { present: true, ids: [...new Set(ids)] };
};

export const exportFileStem = (title: string): string => {
  const stem = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return stem.length === 0 ? "document" : stem;
};

const contentDispositionOf = (title: string, format: DocumentExportFormat): string => {
  const extension = documentExportExtension[format];
  const encoded = encodeURIComponent(`${title}.${extension}`).replaceAll("'", "%27");
  return `attachment; filename="${exportFileStem(title)}.${extension}"; filename*=UTF-8''${encoded}`;
};

type ExportSource =
  | { ok: true; document: DocState }
  | {
      ok: false;
      status: 409 | 500;
      error: "no_current_revision" | "artifact_unavailable" | "unsupported_document_version" | "version_mismatch";
      expectedFormatVersion?: number;
      actualFormatVersion?: number;
      formatVersion?: unknown;
    };

export type DocumentExportOptions = EditingOptions & { readonly printClient?: HtmlPdfPrinter };

export function createDocumentExportApp(options: DocumentExportOptions) {
  const { database, store } = options;
  const db = database.db;
  const cap = maxBytes(options.maxArtifactBytes);
  const documents = options.documentStore ?? drizzleDocumentStore(database);
  const printer = options.printClient ?? createPrintClient();
  const app = new Hono();
  const { sessionUserId } = editingSession(options);
  const docGate = (c: Context): Promise<{ userId: string; row: DocRow } | Response> => docGateFor(c, db, sessionUserId);

  const tabRowOf = async (artifactId: string, tabId: string): Promise<TabRecord | null> =>
    ((await documents.readTabs?.(artifactId)) ?? []).find((tab) => tab.tabId === tabId) ?? null;

  const pdfImageDataUrls = async (
    artifactId: string,
    userId: string,
    document: DocState,
  ): Promise<Map<string, string>> => {
    const images = new Map<string, string>();
    for (const sha256 of docImageDigests(document)) {
      const asset = await deliverableAsset(db, { artifactId, sha256, userId });
      if (asset === undefined) continue;
      const read = await store.getAsset(asset.storageKey, sha256);
      if (!read.ok) continue;
      images.set(sha256, dataUrlOf(asset.contentType, read.value.bytes));
    }
    return images;
  };

  const publishedSource = async (row: DocRow, tabId: string, tab: TabRecord | null): Promise<ExportSource> => {
    const pinned =
      tabId === MAIN_TAB_ID || tab === null
        ? row.storageKey === null || row.sha256 === null
          ? null
          : {
              storageKey: row.storageKey,
              sha256: row.sha256,
              formatVersion: row.formatVersion ?? 2,
            }
        : tab.currentRevisionId === null
          ? null
          : await revisionRow(db, row.id, tab.currentRevisionId);
    if (pinned === null || pinned === undefined || pinned.storageKey === null || pinned.sha256 === null)
      return { ok: false, status: 409, error: "no_current_revision" };
    const parsed = parseDocumentFormatVersion(pinned.formatVersion ?? 2, tabId);
    if (!parsed.ok)
      return {
        ok: false,
        status: 409,
        error: "unsupported_document_version",
        ...(parsed.error.formatVersion === undefined ? {} : { formatVersion: parsed.error.formatVersion }),
      };
    const read = await store.getRevision(pinned.storageKey, pinned.sha256, cap);
    if (!read.ok) return { ok: false, status: 500, error: "artifact_unavailable" };
    const decoded = readRevisionBytes(read.value.bytes, parsed.value, { tabId });
    if (!decoded.ok)
      return {
        ok: false,
        status: 500,
        error: "artifact_unavailable",
      };
    return { ok: true, document: decoded.value };
  };

  const sourceOf = async (row: DocRow, tabId: string, tab: TabRecord | null): Promise<ExportSource> => {
    const draft = await documents.readDraft(row.id, tabId);
    if (draft === null) return publishedSource(row, tabId, tab);
    if (draft.formatVersion !== 2)
      return {
        ok: false,
        status: 409,
        error: "version_mismatch",
        expectedFormatVersion: 2,
        actualFormatVersion: draft.formatVersion,
      };
    const validated = validateDocState(draft.state, { tabId });
    if (!validated.ok) return { ok: false, status: 500, error: "artifact_unavailable" };
    return { ok: true, document: validated.value };
  };

  app.get("/api/artifacts/:id/export", async (c) => {
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const { row } = gate;
    if (!canRead(row)) return c.json({ error: "forbidden" }, 403);
    if (!editsDocumentInApp(row.kind)) return c.json({ error: "wrong_kind" }, 409);
    const parsed = documentExportFormatSchema.safeParse(c.req.query("format"));
    if (!parsed.success) return c.json({ error: "unknown_format" }, 400);
    const tabId = tabIdOfQuery(c.req.query("tabId"));
    if (tabId === null) return c.json({ error: "tab_id_invalid" }, 400);
    const listedTabs = (await documents.readTabs?.(row.id)) ?? [];
    const tab = tabId === MAIN_TAB_ID ? null : await tabRowOf(row.id, tabId);
    if (tabId !== MAIN_TAB_ID && tab === null) return c.json({ error: "unknown_tab" }, 404);
    const selection = selectionOfQuery(c.req.query("selection"));
    if (selection.present && "invalid" in selection) return c.json({ error: "selection_invalid" }, 400);
    const source = await sourceOf(row, tabId, tab);
    if (!source.ok)
      return c.json(
        {
          error: source.error,
          ...(source.expectedFormatVersion === undefined
            ? {}
            : { expectedFormatVersion: source.expectedFormatVersion, actualFormatVersion: source.actualFormatVersion }),
          ...(source.formatVersion === undefined ? {} : { formatVersion: source.formatVersion }),
        },
        source.status,
      );
    const tabIds: string[] = [];
    for (const entry of listedTabs) if (!tabIds.includes(entry.tabId)) tabIds.push(entry.tabId);
    if (!tabIds.includes(MAIN_TAB_ID)) tabIds.unshift(MAIN_TAB_ID);
    if (!tabIds.includes(tabId)) tabIds.push(tabId);
    const tabDocuments: { tabId: string; state: DocState }[] = [];
    let document = source.document;
    for (const id of tabIds) {
      const stateSource =
        id === tabId
          ? source
          : await sourceOf(
              row,
              id,
              id === MAIN_TAB_ID ? null : (listedTabs.find((entry) => entry.tabId === id) ?? null),
            );
      if (!stateSource.ok) {
        if (id === tabId) return c.json({ error: stateSource.error }, stateSource.status);
        continue;
      }
      let tabDocument = stateSource.document;
      if (row.access === "reader") {
        const reservations = await readGenerationPlanForTab(db, row.id, id);
        const projected = publicDocumentOf(tabDocument, reservations);
        if (projected === null) {
          if (id === tabId) return c.json({ error: "artifact_unavailable" }, 500);
          continue;
        }
        tabDocument = projected;
      }
      const exportable = exportableDocState(tabDocument);
      tabDocuments.push({ tabId: id, state: exportable });
      if (id === tabId) document = exportable;
    }
    if (!tabDocuments.some((entry) => entry.tabId === tabId))
      tabDocuments.push({ tabId, state: exportableDocState(document) });
    const allowedTabIds = tabDocuments.map((entry) => entry.tabId);
    const nodeOwner = docNodeOwnerMap(tabDocuments, { allowedTabIds });
    const resolveInternalRef = (ref: { nodeId: string; targetNodeId: string; label: string }) => {
      const owner = nodeOwner.get(ref.targetNodeId);
      if (owner === undefined) return { kind: "out-of-scope" as const };
      if (owner === tabId) return { kind: "link" as const, href: `#${ref.targetNodeId}` };
      return { kind: "plain" as const };
    };
    const resolveLink = (linkRef: { href: string; title: string | null; text: string }) => {
      if (!linkRef.href.startsWith("#n_")) return { kind: "link" as const };
      const target = linkRef.href.slice(1);
      const owner = nodeOwner.get(target);
      if (owner === undefined) return { kind: "plain" as const };
      if (owner === tabId) return { kind: "link" as const, href: `#${target}` };
      return { kind: "plain" as const };
    };
    const renderOptions = {
      tabId,
      tabs: tabDocuments,
      allowedTabIds,
      resolveInternalRef,
      resolveLink,
    };
    if (selection.present) {
      const selected = selectDocState(document, selection.ids);
      if (!selected.ok) return c.json({ error: selected.reason }, 400);
      document = selected.value;
    }
    const format = parsed.data;
    const title = row.title === null || row.title.trim().length === 0 ? "document" : row.title;
    const lang = langOfRequest(c);
    const doc = redactDocExternalRefs(exportableDocState(document));
    if (format === "pdf") {
      try {
        const visible = doc;
        const images = await pdfImageDataUrls(row.id, gate.userId, visible);
        const { pdf } = await renderDocumentPdf(printer, {
          document: visible,
          title,
          tabId: renderOptions.tabId,
          resolveImage: (image) => {
            const src = images.get(image.sha256);
            return src === undefined ? { kind: "unavailable" } : { kind: "authorized", src };
          },
          resolveInternalRef: renderOptions.resolveInternalRef,
          resolveLink: renderOptions.resolveLink,
          tabs: renderOptions.tabs,
          allowedTabIds: renderOptions.allowedTabIds,
        });
        return c.body(new Uint8Array(pdf), 200, {
          "content-type": documentExportMime[format],
          "content-disposition": contentDispositionOf(title, format),
          "cache-control": "no-store",
        });
      } catch (error) {
        const failure = pdfFailureOf(error);
        return c.json(failure.body, failure.status);
      }
    }
    let bytes: Uint8Array;
    if (format === "markdown") {
      bytes = new TextEncoder().encode(renderDocMarkdown(doc, renderOptions));
    } else if (format === "text") {
      bytes = new TextEncoder().encode(renderDocPlainText(doc, renderOptions));
    } else if (format === "docx") {
      bytes = await renderDocDocx(doc, renderOptions);
    } else {
      const imageDataUrls = await pdfImageDataUrls(row.id, gate.userId, doc);
      const rendered = renderDocExportHtml(doc, {
        title,
        ...(lang === undefined ? {} : { lang }),
        ...renderOptions,
        resolveImage: (image) => {
          const src = imageDataUrls.get(image.sha256);
          return src === undefined ? { kind: "unavailable" } : { kind: "authorized", src };
        },
      });
      if (!rendered.ok) return c.json({ error: "artifact_unavailable" }, 500);
      bytes = new TextEncoder().encode(rendered.html);
    }
    return c.body(new Uint8Array(bytes), 200, {
      "content-type": documentExportMime[format],
      "content-disposition": contentDispositionOf(title, format),
      "cache-control": "no-store",
    });
  });
  return app;
}
