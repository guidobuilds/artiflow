import { Hono, type Context } from "hono";

import {
  documentExportExtension,
  documentExportFormatSchema,
  documentExportMime,
  type DocumentExportFormat,
} from "@artiflow/contracts/document";
import {
  exportableDocV2State,
  renderDocV2Docx,
  renderDocV2ExportHtml,
  renderDocV2Markdown,
  renderDocV2PlainText,
  selectDocV2State,
} from "@artiflow/domain/doc-v2-export";
import {
  exportFileStem,
  renderDocumentExport,
  selectMarkdownText,
  withoutPendingBlocks,
} from "@artiflow/domain/document-export";
import { editsDocumentInApp } from "@artiflow/domain/kinds";
import {
  parseDocumentFormatVersion,
  readRevisionBytes,
  type VersionedDocumentContent,
} from "@artiflow/domain/doc-readers";

import { drizzleDocumentStore } from "../adapters/postgres/documents-store.ts";
import { createPrintClient, type HtmlPdfPrinter } from "../adapters/print/client.ts";
import { dataUrlOf, pdfFailureOf, renderDocumentPdf } from "../adapters/print/document-pdf.ts";
import { MAIN_TAB_ID, textAt, type TabRecord } from "../domain/documents/service.ts";
import { docV2OperationApplier } from "../domain/documents/doc-v2-persistence.ts";
import { revisionRow } from "../domain/revisions.ts";
import { docGateFor, editingSession, maxBytes, type DocRow, type EditingOptions } from "./editing.ts";
import { deliverableAsset } from "./assets.ts";
import { docV2AssetDigests, publicDocumentOf, readGenerationPlanForTab } from "./public-access.ts";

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

const contentDispositionOf = (title: string, format: DocumentExportFormat): string => {
  const extension = documentExportExtension[format];
  const encoded = encodeURIComponent(`${title}.${extension}`).replaceAll("'", "%27");
  return `attachment; filename="${exportFileStem(title)}.${extension}"; filename*=UTF-8''${encoded}`;
};

type ExportSource =
  | { ok: true; document: VersionedDocumentContent }
  | {
      ok: false;
      status: 409 | 500;
      error: "no_current_revision" | "artifact_unavailable" | "unsupported_document_version" | "version_mismatch";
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
    document: VersionedDocumentContent,
  ): Promise<Map<string, string>> => {
    const images = new Map<string, string>();
    if (document.formatVersion !== 2) return images;
    for (const sha256 of docV2AssetDigests(document)) {
      const asset = await deliverableAsset(db, { artifactId, sha256, userId });
      if (asset === undefined) continue;
      const read = await store.getAsset(asset.storageKey, sha256);
      if (!read.ok) continue;
      images.set(sha256, dataUrlOf(asset.contentType, read.value.bytes));
    }
    return images;
  };

  const pdfResponse = async (
    c: Context,
    document: VersionedDocumentContent,
    title: string,
    userId: string,
    artifactId: string,
    format: DocumentExportFormat,
  ): Promise<Response> => {
    try {
      const visible: VersionedDocumentContent =
        document.formatVersion === 2
          ? exportableDocV2State(document)
          : { formatVersion: 1, text: withoutPendingBlocks(document.text) };
      const images = await pdfImageDataUrls(artifactId, userId, visible);
      const { pdf } = await renderDocumentPdf(printer, {
        document: visible,
        title,
        resolveImage: (image) => {
          const src = images.get(image.sha256);
          return src === undefined ? { kind: "unavailable" } : { kind: "authorized", src };
        },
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
  };

  const publishedSource = async (row: DocRow, tabId: string, tab: TabRecord | null): Promise<ExportSource> => {
    const pinned =
      tabId === MAIN_TAB_ID || tab === null
        ? row.storageKey === null || row.sha256 === null
          ? null
          : {
              storageKey: row.storageKey,
              sha256: row.sha256,
              formatVersion: row.formatVersion ?? 1,
            }
        : tab.currentRevisionId === null
          ? null
          : await revisionRow(db, row.id, tab.currentRevisionId);
    if (pinned === null || pinned === undefined || pinned.storageKey === null || pinned.sha256 === null)
      return { ok: false, status: 409, error: "no_current_revision" };
    const parsed = parseDocumentFormatVersion(pinned.formatVersion ?? 1, tabId);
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
    if (!decoded.ok) {
      if (decoded.error.code === "unsupported_document_version")
        return {
          ok: false,
          status: 409,
          error: "unsupported_document_version",
          ...(decoded.error.formatVersion === undefined ? {} : { formatVersion: decoded.error.formatVersion }),
        };
      return { ok: false, status: 500, error: "artifact_unavailable" };
    }
    return { ok: true, document: decoded.value };
  };

  const sourceOf = async (row: DocRow, tabId: string, tab: TabRecord | null): Promise<ExportSource> => {
    const draft = await documents.readDraft(row.id, tabId);
    if (draft === null) return publishedSource(row, tabId, tab);
    const resolved = await textAt({
      store: documents,
      artifactStore: store,
      artifactId: row.id,
      seq: draft.seq,
      tabId,
      applyDocV2Operations: docV2OperationApplier,
    });
    if (!resolved.ok) {
      if (resolved.reason === "unsupported_document_version")
        return {
          ok: false,
          status: 409,
          error: "unsupported_document_version",
          ...(resolved.formatVersion === undefined ? {} : { formatVersion: resolved.formatVersion }),
        };
      return { ok: false, status: 500, error: "artifact_unavailable" };
    }
    const document: VersionedDocumentContent =
      "doc" in resolved.value ? resolved.value.doc : { formatVersion: 1, text: resolved.value.text };
    return { ok: true, document };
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
    const tab = tabId === MAIN_TAB_ID ? null : await tabRowOf(row.id, tabId);
    if (tabId !== MAIN_TAB_ID && tab === null) return c.json({ error: "unknown_tab" }, 404);
    const selection = selectionOfQuery(c.req.query("selection"));
    if (selection.present && "invalid" in selection) return c.json({ error: "selection_invalid" }, 400);
    const source = await sourceOf(row, tabId, tab);
    if (!source.ok)
      return c.json(
        { error: source.error, ...(source.formatVersion === undefined ? {} : { formatVersion: source.formatVersion }) },
        source.status,
      );
    let document = source.document;
    if (row.access === "reader" && document.formatVersion === 2) {
      const reservations = await readGenerationPlanForTab(db, row.id, tabId);
      const projected = publicDocumentOf(document, reservations);
      if (projected === null) return c.json({ error: "artifact_unavailable" }, 500);
      document = projected;
    }
    if (selection.present) {
      if (document.formatVersion === 2) {
        const selected = selectDocV2State(document, selection.ids);
        if (!selected.ok) return c.json({ error: selected.reason }, 400);
        document = selected.value;
      } else {
        const selected = selectMarkdownText(document.text, selection.ids);
        if (selected === null) return c.json({ error: "selection_invalid" }, 400);
        document = { formatVersion: 1, text: selected };
      }
    }
    const format = parsed.data;
    const title = row.title === null || row.title.trim().length === 0 ? "document" : row.title;
    const lang = langOfRequest(c);
    if (document.formatVersion === 2) {
      if (format === "pdf") return pdfResponse(c, document, title, gate.userId, row.id, format);
      const doc = exportableDocV2State(document);
      let bytes: Uint8Array;
      if (format === "markdown") {
        bytes = new TextEncoder().encode(renderDocV2Markdown(doc));
      } else if (format === "text") {
        bytes = new TextEncoder().encode(renderDocV2PlainText(doc, { tabId }));
      } else if (format === "docx") {
        bytes = await renderDocV2Docx(doc, { tabId });
      } else {
        const imageDataUrls = await pdfImageDataUrls(row.id, gate.userId, doc);
        const rendered = renderDocV2ExportHtml(doc, {
          title,
          ...(lang === undefined ? {} : { lang }),
          tabId,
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
    }
    if (format === "pdf") return pdfResponse(c, document, title, gate.userId, row.id, format);
    const rendered = await renderDocumentExport({
      text: document.text,
      format,
      title,
      ...(lang === undefined ? {} : { lang }),
    });
    return c.body(new Uint8Array(rendered), 200, {
      "content-type": documentExportMime[format],
      "content-disposition": contentDispositionOf(title, format),
      "cache-control": "no-store",
    });
  });

  return app;
}
