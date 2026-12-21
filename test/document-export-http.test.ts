import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";

import { createDocumentExportApp } from "../apps/api/src/routes/export.ts";
import { HtmlPdfError, type HtmlPdfErrorCode, type HtmlPdfPrinter } from "../apps/api/src/adapters/print/client.ts";
import type { EditingOptions } from "../apps/api/src/routes/editing.ts";
import type { DocumentStore, TabRecord } from "../apps/api/src/domain/documents/service.ts";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { createDocIndexBlock } from "@artiflow/domain/doc-navigation";
import {
  assetStorageKey,
  newRevisionStorageKey,
  type ArtifactStore,
} from "../apps/api/src/domain/storage/artifact-store.ts";
import { memoryStore, type MemoryDriver } from "./helpers/storage-fakes.ts";
import { docxXml } from "./helpers/docx-inspect.ts";

const OWNER_ID = randomUUID();
const DOCUMENT_ID = randomUUID();
const NOTES_REVISION_ID = randomUUID();
const DASHBOARD_ORIGIN = "https://dashboard.test";
const printedHtml: string[] = [];
const fakePrinter: HtmlPdfPrinter = {
  print: async (html: string) => {
    printedHtml.push(html);
    return { pdf: new TextEncoder().encode("%PDF-1.4 fake\n"), durationMs: 1 };
  },
  stats: () => ({ active: 0, queued: 0, closed: false }),
  close: async () => undefined,
};

const nodeId = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const docOf = (blocks: readonly Record<string, unknown>[]): string =>
  JSON.stringify({
    formatVersion: 2,
    kind: "doc",
    doc: { type: "doc", attrs: { schemaVersion: 1 }, content: blocks },
  });
const paragraph = (id: number, text: string): Record<string, unknown> => ({
  type: "paragraph",
  attrs: { nodeId: nodeId(id) },
  content: [{ type: "text", text }],
});
const V2_EXPORT_DOC = docOf([
  {
    type: "heading",
    attrs: { nodeId: nodeId(1), level: 1 },
    content: [{ type: "text", text: "Release notes" }],
  },
  paragraph(2, "Ship the export to the dashboard."),
]);
const NOTES_DOC = docOf([
  {
    type: "heading",
    attrs: { nodeId: nodeId(3), level: 2 },
    content: [{ type: "text", text: "Notes" }],
  },
  paragraph(4, "Second tab body."),
]);
const MARKDOWN = "# Release notes\n\nShip the export to the dashboard.\n";
const NOTES_MARKDOWN = "## Notes\n\nSecond tab body.\n";
const V2_DOCUMENTO = docOf([paragraph(90, "Documento v2")]);

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const pinned = (text: string): { storageKey: string; sha256: string; bytes: Uint8Array } => {
  const bytes = Buffer.from(text);
  return { storageKey: newRevisionStorageKey(), sha256: digestOf(bytes), bytes };
};

type WorldInput = {
  access?: string;
  kind?: string;
  title?: string | null;
  tabBody?: string;
  mainBody?: string;
  mainFormatVersion?: number;
  tabFormatVersion?: number;
  unknownDocument?: boolean;
  assets?: { sha256: string; contentType: string; bytes: Uint8Array }[];
};

type World = {
  driver: MemoryDriver;
  store: ArtifactStore;
  documents: DocumentStore;
  database: Database;
  row: Record<string, unknown>;
  notesRevisionId: string;
};

function world(input: WorldInput = {}): World {
  const main = pinned(input.mainBody ?? V2_EXPORT_DOC);
  const notes = pinned(input.tabBody ?? NOTES_DOC);
  const { store, driver } = memoryStore();
  driver.seed(main.storageKey, main.bytes);
  driver.seed(notes.storageKey, notes.bytes);
  const row = {
    id: DOCUMENT_ID,
    ownerId: OWNER_ID,
    kind: input.kind ?? "doc",
    title: input.title === undefined ? "Release notes" : input.title,
    revisionId: randomUUID(),
    revisionNumber: 2,
    storageKey: main.storageKey,
    sha256: main.sha256,
    publishedSeq: 4,
    formatVersion: input.mainFormatVersion ?? 2,
    access: input.access ?? "owner",
  };
  const tabs: TabRecord[] = [
    {
      artifactId: DOCUMENT_ID,
      tabId: "notes",
      name: "Notes",
      position: 1,
      publishedSeq: 5,
      currentRevisionId: NOTES_REVISION_ID,
    },
  ];
  const documents = {
    readDraft: async (): Promise<null> => null,
    readTabs: async (): Promise<TabRecord[]> => tabs,
  } as unknown as DocumentStore;
  const gateRows = input.unknownDocument === true ? [] : [row];
  const revisionRows = [
    {
      id: NOTES_REVISION_ID,
      storageKey: notes.storageKey,
      sha256: notes.sha256,
      formatVersion: input.tabFormatVersion ?? 2,
    },
  ];
  const assetRows = (input.assets ?? []).map((asset) => ({
    storageKey: assetStorageKey(asset.sha256),
    contentType: asset.contentType,
  }));
  for (const asset of input.assets ?? []) driver.seed(assetStorageKey(asset.sha256), asset.bytes, asset.contentType);
  const database = {
    db: {
      select: () => {
        const joins = { left: 0, inner: 0 };
        const chain = {
          from: () => chain,
          leftJoin: () => {
            joins.left += 1;
            return chain;
          },
          innerJoin: () => {
            joins.inner += 1;
            return chain;
          },
          where: () => Promise.resolve(joins.inner > 0 ? assetRows : joins.left > 0 ? gateRows : revisionRows),
        };
        return chain;
      },
    },
  } as unknown as Database;
  return { driver, store, documents, database, row, notesRevisionId: NOTES_REVISION_ID };
}

const sessionAuth = {
  api: { getSession: async () => ({ user: { id: OWNER_ID } }) },
} as unknown as EditingOptions["auth"];

const appOf = (world: World, printer: HtmlPdfPrinter = fakePrinter) =>
  createDocumentExportApp({
    database: world.database,
    auth: sessionAuth,
    store: world.store,
    publicOrigin: DASHBOARD_ORIGIN,
    documentStore: world.documents,
    printClient: printer,
  });

const exportOf = (world: World, query: string, printer: HtmlPdfPrinter = fakePrinter) =>
  appOf(world, printer).request(`/api/artifacts/${DOCUMENT_ID}/export${query}`, {
    headers: { origin: DASHBOARD_ORIGIN },
  });

const bodyBytes = async (response: Response): Promise<Buffer> => Buffer.from(await response.arrayBuffer());

test("markdown export streams the Doc projection as an attachment named after the title", async () => {
  const response = await exportOf(world({ title: "Release Notes" }), "?format=markdown");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/markdown; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(response.headers.get("content-disposition") ?? "", /^attachment; filename="release-notes\.md";/);
  assert.equal(await response.text(), MARKDOWN);
});

test("text export renders plain text without markdown markers", async () => {
  const response = await exportOf(world(), "?format=text");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/plain; charset=utf-8");
  const text = await response.text();
  assert.match(text, /Release notes/);
  assert.match(text, /Ship the export to the dashboard\./);
  assert.doesNotMatch(text, /#/);
});

test("html export is one self-contained html document", async () => {
  const response = await exportOf(world(), "?format=html");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
  const text = await response.text();
  assert.ok(text.startsWith("<!doctype html>"));
  assert.match(text, /<title>Release notes<\/title>/);
});

test("pdf export returns bytes from the print service built from the printable document", async () => {
  printedHtml.length = 0;
  const response = await exportOf(world(), "?format=pdf");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/pdf");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal((await bodyBytes(response)).subarray(0, 4).toString("latin1"), "%PDF");
  assert.equal(printedHtml.length, 1);
  const html = printedHtml[0] ?? "";
  assert.ok(html.startsWith("<!doctype html>"));
  assert.match(html, /<article class="doc" data-format-version="2"/);
  assert.match(html, /Release notes/);
  assert.match(html, /Ship the export to the dashboard\./);
});

test("structured pdf print html renders tables, safe links, headings and image placeholders", async () => {
  const source = docOf([
    { type: "heading", attrs: { nodeId: nodeId(10), level: 1 }, content: [{ type: "text", text: "Cabecera" }] },
    {
      type: "paragraph",
      attrs: { nodeId: nodeId(11) },
      content: [
        { type: "text", text: "Ver " },
        { type: "text", text: "externo", marks: [{ type: "link", attrs: { href: "https://example.com/docs" } }] },
      ],
    },
    {
      type: "table",
      attrs: {
        nodeId: nodeId(12),
        columns: [
          { key: "a", label: "A", type: "text", formula: null, alignment: "left" },
          { key: "b", label: "B", type: "text", formula: null, alignment: "left" },
        ],
      },
      content: [
        {
          type: "tableRow",
          attrs: { nodeId: nodeId(13) },
          content: [
            { type: "tableHeader", attrs: { nodeId: nodeId(14) }, content: [paragraph(15, "A")] },
            { type: "tableHeader", attrs: { nodeId: nodeId(16) }, content: [paragraph(17, "B")] },
          ],
        },
        {
          type: "tableRow",
          attrs: { nodeId: nodeId(18) },
          content: [
            { type: "tableCell", attrs: { nodeId: nodeId(19) }, content: [paragraph(20, "1")] },
            { type: "tableCell", attrs: { nodeId: nodeId(21) }, content: [paragraph(22, "2")] },
          ],
        },
      ],
    },
    { type: "heading", attrs: { nodeId: nodeId(23), level: 2 }, content: [{ type: "text", text: "Detalles" }] },
    {
      type: "image",
      attrs: {
        nodeId: nodeId(24),
        kind: "asset",
        sha256: "c".repeat(64),
        alt: "Foto",
        caption: null,
        width: null,
        alignment: "center",
      },
    },
  ]);
  printedHtml.length = 0;
  const response = await exportOf(world({ mainBody: source, title: "Tabla" }), "?format=pdf");
  assert.equal(response.status, 200, await response.clone().text());
  const html = printedHtml[0] ?? "";
  assert.ok(html.includes("<table"));
  assert.match(html, /Cabecera/);
  assert.match(html, /Detalles/);
  assert.ok(html.includes('href="https://example.com/docs"'));
  assert.doesNotMatch(html, /href="javascript:/);
  assert.match(html, /data-image-state="unavailable"|doc-image-placeholder/);
  assert.equal(html.includes("<img"), false);
});

test("docx export returns a zip container with the word mime type", async () => {
  const response = await exportOf(world(), "?format=docx");
  assert.equal(response.status, 200);
  assert.equal(
    response.headers.get("content-type"),
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  );
  assert.equal((await bodyBytes(response)).subarray(0, 2).toString("latin1"), "PK");
});

test("a tabId exports that tab's own published text", async () => {
  const scoped = world();
  const response = await exportOf(scoped, "?format=markdown&tabId=notes");
  assert.equal(response.status, 200);
  assert.equal(await response.text(), NOTES_MARKDOWN);
  const main = await exportOf(scoped, "?format=markdown&tabId=main");
  assert.equal(await main.text(), MARKDOWN);
});

test("an unknown tab and an unknown format are refused before any render", async () => {
  const scoped = world();
  const unknownTab = await exportOf(scoped, "?format=markdown&tabId=missing");
  assert.equal(unknownTab.status, 404);
  assert.deepEqual(await unknownTab.json(), { error: "unknown_tab" });
  const badTabId = await exportOf(scoped, "?format=markdown&tabId=NOT+A+TAB");
  assert.equal(badTabId.status, 400);
  const unknownFormat = await exportOf(scoped, "?format=epub");
  assert.equal(unknownFormat.status, 400);
  assert.deepEqual(await unknownFormat.json(), { error: "unknown_format" });
  const missingFormat = await exportOf(scoped, "");
  assert.equal(missingFormat.status, 400);
  assert.deepEqual(await missingFormat.json(), { error: "unknown_format" });
});

test("export requires read access to the artifact", async () => {
  const unreadable = await exportOf(world({ access: "none" }), "?format=markdown");
  assert.equal(unreadable.status, 403);
  assert.deepEqual(await unreadable.json(), { error: "forbidden" });
  const missing = await exportOf(world({ unknownDocument: true }), "?format=markdown");
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "not_found" });
  const shared = await exportOf(world({ access: "reader" }), "?format=markdown");
  assert.equal(shared.status, 200);
});

test("a structured revision renders every exchange format from the shared reading model", async () => {
  const expectedMime: Record<string, string> = {
    markdown: "text/markdown; charset=utf-8",
    text: "text/plain; charset=utf-8",
    html: "text/html; charset=utf-8",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    pdf: "application/pdf",
  };
  for (const format of ["markdown", "text", "html", "docx", "pdf"]) {
    const scoped = world({ mainFormatVersion: 2, mainBody: V2_DOCUMENTO });
    const bytesBefore = Buffer.from(
      scoped.driver.objects.get(scoped.row.storageKey as string)?.bytes ?? new Uint8Array(),
    );
    printedHtml.length = 0;
    const response = await exportOf(scoped, `?format=${format}`);
    assert.equal(response.status, 200, `${format}: ${await response.clone().text()}`);
    assert.equal(response.headers.get("content-type"), expectedMime[format]);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const bytes = await bodyBytes(response);
    if (format === "pdf") {
      assert.equal(bytes.subarray(0, 4).toString("latin1"), "%PDF");
      const html = printedHtml[0] ?? "";
      assert.match(html, /<article class="doc" data-format-version="2"/);
      assert.match(html, /<body class="doc-page">/);
      assert.match(html, /Documento v2/);
    } else if (format === "docx") {
      assert.equal(bytes.subarray(0, 2).toString("latin1"), "PK");
    } else {
      const body = bytes.toString("utf8");
      assert.match(body, /Documento v2/);
      if (format === "html") {
        assert.ok(body.startsWith("<!doctype html>"));
        assert.match(body, /<article class="doc" data-format-version="2"/);
        assert.match(body, /@media print/);
        assert.match(body, /<html lang="en">/);
      }
    }
    assert.deepEqual(
      Buffer.from(scoped.driver.objects.get(scoped.row.storageKey as string)?.bytes ?? new Uint8Array()),
      bytesBefore,
    );
  }
  const tabbed = world({ tabFormatVersion: 2, tabBody: V2_DOCUMENTO });
  const tabResponse = await exportOf(tabbed, "?format=markdown&tabId=notes");
  assert.equal(tabResponse.status, 200);
  assert.match(await tabResponse.text(), /Documento v2/);
  printedHtml.length = 0;
  const tabPdf = await exportOf(tabbed, "?format=pdf&tabId=notes");
  assert.equal(tabPdf.status, 200);
  const tabHtml = printedHtml[printedHtml.length - 1] ?? "";
  assert.match(tabHtml, /Documento v2/);
  assert.equal(tabHtml.includes("Ship the export"), false, "a tab PDF never includes another tab");
  const langResponse = await exportOf(
    world({ mainFormatVersion: 2, mainBody: V2_DOCUMENTO }),
    "?format=html&lang=es-ES",
  );
  assert.equal(langResponse.status, 200);
  assert.match(await langResponse.text(), /<html lang="es-ES">/);
});

test("structured pdf export materializes only deliverable assets and leaves others unavailable", async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const sha = createHash("sha256").update(png).digest("hex");
  const source = JSON.stringify({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "paragraph",
          attrs: { nodeId: "n_0123456789abcdef0123456789abcdef" },
          content: [{ type: "text", text: "Recurso v2" }],
        },
        {
          type: "image",
          attrs: {
            nodeId: "n_11111111111111111111111111111111",
            kind: "asset",
            sha256: sha,
            alt: "Portada",
            caption: null,
            width: null,
            alignment: "center",
          },
        },
      ],
    },
  });
  const authorized = world({
    mainFormatVersion: 2,
    mainBody: source,
    title: "Recursos",
    assets: [{ sha256: sha, contentType: "image/png", bytes: png }],
  });
  printedHtml.length = 0;
  const authorizedPdf = await exportOf(authorized, "?format=pdf");
  assert.equal(authorizedPdf.status, 200);
  const authorizedHtml = printedHtml[printedHtml.length - 1] ?? "";
  assert.match(authorizedHtml, /data-image-state="authorized"/);
  assert.ok(authorizedHtml.includes(`data:image/png;base64,${Buffer.from(png).toString("base64")}`));
  const denied = world({ mainFormatVersion: 2, mainBody: source, title: "Recursos" });
  printedHtml.length = 0;
  const deniedPdf = await exportOf(denied, "?format=pdf");
  assert.equal(deniedPdf.status, 200);
  const deniedHtml = printedHtml[printedHtml.length - 1] ?? "";
  assert.match(deniedHtml, /data-image-state="unavailable"/);
  assert.equal(deniedHtml.includes("data:image/png"), false);
});

test("pdf export maps print service failures to typed responses without fallback bytes", async () => {
  const cases: readonly [HtmlPdfErrorCode, number, Record<string, unknown>][] = [
    ["input_too_large", 413, { error: "too_large", maxBytes: 4 * 1024 * 1024, stage: "html" }],
    ["output_too_large", 413, { error: "too_large", maxBytes: 32 * 1024 * 1024, stage: "pdf" }],
    ["unavailable", 503, { error: "pdf_unavailable" }],
    ["closed", 503, { error: "pdf_unavailable" }],
    ["invalid_options", 503, { error: "pdf_unavailable" }],
    ["busy", 503, { error: "pdf_busy" }],
    ["timeout", 504, { error: "pdf_timeout" }],
    ["invalid_input", 500, { error: "pdf_render_failed" }],
    ["unsafe_content", 500, { error: "pdf_render_failed" }],
    ["print_failed", 500, { error: "pdf_render_failed" }],
  ];
  for (const [code, status, body] of cases) {
    const printer: HtmlPdfPrinter = {
      print: async () => {
        throw new HtmlPdfError(code, "forced failure");
      },
      stats: () => ({ active: 0, queued: 0, closed: false }),
      close: async () => undefined,
    };
    const response = await exportOf(world(), "?format=pdf", printer);
    assert.equal(response.status, status, code);
    assert.deepEqual(await response.json(), body, code);
    assert.equal(response.headers.get("content-type"), "application/json", code);
  }
});

test("structured html export escapes content and leaves unauthorized resources unmaterialized", async () => {
  const hostile = JSON.stringify({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "heading",
          attrs: { level: 1, nodeId: "n_00000000000000000000000000000001" },
          content: [{ type: "text", text: "Título <script>alert(1)</script> & 🎯" }],
        },
        {
          type: "image",
          attrs: {
            nodeId: "n_00000000000000000000000000000002",
            kind: "asset",
            sha256: "b".repeat(64),
            alt: "Portada <sintética>",
            caption: null,
            width: null,
            alignment: "center",
          },
        },
      ],
    },
  });
  const scoped = world({ mainFormatVersion: 2, mainBody: hostile, title: "Notas <v2>" });
  const response = await exportOf(scoped, "?format=html");
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<title>Notas &lt;v2&gt;<\/title>/);
  assert.match(html, /Título &lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; 🎯/);
  assert.equal(/<script>alert\(1\)<\/script>/.test(html), false);
  assert.equal(html.includes("<img"), false, "an unapproved asset is never materialized by export");
  assert.match(html, /Portada &lt;sintética&gt;/);
});

test("a document-scope index and cross-tab references use authorized tabs without merging their bodies", async () => {
  const mainHeading = nodeId(30);
  const notesHeading = nodeId(31);
  const notesTarget = nodeId(32);
  const index = createDocIndexBlock({
    nodeId: nodeId(33),
    config: { levels: [1, 2], scope: "document" },
    entries: [
      { nodeId: mainHeading, level: 1, title: "Main heading", tabId: "main" },
      { nodeId: notesHeading, level: 1, title: "Notes heading", tabId: "notes" },
    ],
    mintNodeId: (() => {
      let next = 40;
      return () => nodeId(next++);
    })(),
  });
  const mainDoc = docOf([
    { type: "heading", attrs: { nodeId: mainHeading, level: 1 }, content: [{ type: "text", text: "Main heading" }] },
    index,
    {
      type: "paragraph",
      attrs: { nodeId: nodeId(34) },
      content: [
        { type: "text", text: "See " },
        { type: "internalRef", attrs: { nodeId: nodeId(35), targetNodeId: notesTarget, label: "See notes" } },
      ],
    },
  ]);
  const notesDoc = docOf([
    { type: "heading", attrs: { nodeId: notesHeading, level: 1 }, content: [{ type: "text", text: "Notes heading" }] },
    {
      type: "paragraph",
      attrs: { nodeId: notesTarget },
      content: [{ type: "text", text: "Notes body only." }],
    },
  ]);
  const scoped = world({ mainFormatVersion: 2, mainBody: mainDoc, tabFormatVersion: 2, tabBody: notesDoc });

  for (const format of ["markdown", "text", "html", "docx"]) {
    const response = await exportOf(scoped, `?format=${format}&tabId=main`);
    assert.equal(response.status, 200, `${format}: ${await response.clone().text()}`);
    const body =
      format === "docx"
        ? docxXml(new Uint8Array(await response.arrayBuffer())).documentXml
        : await response.text();
    assert.ok(body.includes("Notes heading"), `${format} lists the authorized tab in the TOC`);
    assert.ok(body.includes("See notes"), `${format} keeps the cross-tab reference label`);
    assert.equal(body.includes("Notes body only."), false, `${format} never merges another tab's body`);
    assert.equal(body.includes(notesHeading), false, `${format} never prints a cross-tab TOC target id`);
    assert.equal(body.includes(notesTarget), false, `${format} never prints a cross-tab reference target id`);
    assert.equal(body.includes("out-of-scope"), false, `${format} does not treat an authorized tab as out of scope`);
  }

  printedHtml.length = 0;
  const pdf = await exportOf(scoped, "?format=pdf&tabId=main");
  assert.equal(pdf.status, 200);
  const pdfHtml = printedHtml[0] ?? "";
  assert.ok(pdfHtml.includes("Notes heading"));
  assert.ok(pdfHtml.includes("See notes"));
  assert.equal(pdfHtml.includes("Notes body only."), false);
  assert.equal(pdfHtml.includes(notesHeading), false);
  assert.equal(pdfHtml.includes(notesTarget), false);
  assert.equal(pdfHtml.includes("out-of-scope"), false);

  const notesExport = await exportOf(scoped, "?format=text&tabId=notes");
  assert.equal(notesExport.status, 200);
  const notesText = await notesExport.text();
  assert.ok(notesText.includes("Notes body only."));
  assert.equal(notesText.includes("Main heading"), false, "a tab without an index stays scoped to its own body");
});

test("an unknown revision version refuses export typed on main and tab", async () => {
  const main = world({ mainFormatVersion: 3 });
  const mainResponse = await exportOf(main, "?format=markdown");
  assert.equal(mainResponse.status, 409);
  assert.deepEqual(await mainResponse.json(), { error: "unsupported_document_version", formatVersion: 3 });
  const tab = world({ tabFormatVersion: 3 });
  const tabResponse = await exportOf(tab, "?format=markdown&tabId=notes");
  assert.equal(tabResponse.status, 409);
  assert.deepEqual(await tabResponse.json(), { error: "unsupported_document_version", formatVersion: 3 });
});
