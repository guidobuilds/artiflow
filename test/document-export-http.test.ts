import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";

import { createDocumentExportApp } from "../apps/api/src/routes/export.ts";
import { HtmlPdfError, type HtmlPdfErrorCode, type HtmlPdfPrinter } from "../apps/api/src/adapters/print/client.ts";
import type { EditingOptions } from "../apps/api/src/routes/editing.ts";
import type { DocumentStore, TabRecord } from "../apps/api/src/domain/documents/service.ts";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import {
  assetStorageKey,
  newRevisionStorageKey,
  type ArtifactStore,
} from "../apps/api/src/domain/storage/artifact-store.ts";
import { memoryStore, type MemoryDriver } from "./helpers/storage-fakes.ts";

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

const MARKDOWN = "# Release notes\n\nShip **the export** to the dashboard.\n";
const NOTES_MARKDOWN = "## Notes\n\nSecond tab body.\n";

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
  const main = pinned(input.mainBody ?? MARKDOWN);
  const notes = pinned(input.tabBody ?? NOTES_MARKDOWN);
  const { store, driver } = memoryStore();
  driver.seed(main.storageKey, main.bytes);
  driver.seed(notes.storageKey, notes.bytes);
  const row = {
    id: DOCUMENT_ID,
    ownerId: OWNER_ID,
    kind: input.kind ?? "markdown",
    title: input.title === undefined ? "Release notes" : input.title,
    revisionId: randomUUID(),
    revisionNumber: 2,
    storageKey: main.storageKey,
    sha256: main.sha256,
    publishedSeq: 4,
    formatVersion: input.mainFormatVersion ?? 1,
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
      formatVersion: input.tabFormatVersion ?? 1,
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

test("markdown export streams the stored text as an attachment named after the title", async () => {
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
  assert.doesNotMatch(text, /\*\*/);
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
  assert.ok(html.includes('<h1 id="release-notes">Release notes</h1>'));
  assert.ok(html.includes("<strong>the export</strong>"));
  assert.ok(html.includes('href="#release-notes"') === false);
});

test("v1 pdf print html renders tables, safe links, heading anchors and image placeholders", async () => {
  const source =
    "# Cabecera\n\n[externo](https://example.com/docs) [interno](#detalles) [relativo](./otro.md) [malo](javascript:alert(1))\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n## Detalles\n\n![Foto](./image.png)\n";
  printedHtml.length = 0;
  const response = await exportOf(world({ mainBody: source, title: "Tabla" }), "?format=pdf");
  assert.equal(response.status, 200);
  const html = printedHtml[0] ?? "";
  assert.ok(html.includes("<table>"));
  assert.ok(html.includes('<h1 id="cabecera">Cabecera</h1>'));
  assert.ok(html.includes('<h2 id="detalles">Detalles</h2>'));
  assert.ok(html.includes('href="https://example.com/docs"'));
  assert.ok(html.includes('href="#detalles"'));
  assert.doesNotMatch(html, /href="\.\/otro\.md"/);
  assert.doesNotMatch(html, /href="javascript:/);
  assert.ok(html.includes('class="doc-image-placeholder"'));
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

const V2_EXPORT_DOC = JSON.stringify({
  formatVersion: 2,
  kind: "doc",
  doc: {
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "paragraph",
        attrs: { nodeId: "n_0123456789abcdef0123456789abcdef" },
        content: [{ type: "text", text: "Documento v2" }],
      },
    ],
  },
});

test("a v2 revision renders html and pdf from the shared reader and refuses other formats typed", async () => {
  for (const format of ["markdown", "text", "html", "docx", "pdf"]) {
    const scoped = world({ mainFormatVersion: 2, mainBody: V2_EXPORT_DOC });
    const bytesBefore = Buffer.from(
      scoped.driver.objects.get(scoped.row.storageKey as string)?.bytes ?? new Uint8Array(),
    );
    printedHtml.length = 0;
    const response = await exportOf(scoped, `?format=${format}`);
    if (format === "html") {
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.match(response.headers.get("content-disposition") ?? "", /name="release-notes\.html"/i);
      const html = await response.text();
      assert.ok(html.startsWith("<!doctype html>"));
      assert.match(html, /<article class="docv2" data-format-version="2"/);
      assert.match(html, /Documento v2/);
      assert.match(html, /@media print/);
    } else if (format === "pdf") {
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get("content-type"), "application/pdf");
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.match(response.headers.get("content-disposition") ?? "", /name="release-notes\.pdf"/i);
      assert.equal((await bodyBytes(response)).subarray(0, 4).toString("latin1"), "%PDF");
      const html = printedHtml[0] ?? "";
      assert.match(html, /<article class="docv2" data-format-version="2"/);
      assert.match(html, /<body class="docv2-page">/);
      assert.match(html, /Documento v2/);
    } else {
      assert.equal(response.status, 409, format);
      assert.deepEqual(await response.json(), {
        error: "version_mismatch",
        expectedFormatVersion: 1,
        actualFormatVersion: 2,
        format,
      });
    }
    assert.deepEqual(
      Buffer.from(scoped.driver.objects.get(scoped.row.storageKey as string)?.bytes ?? new Uint8Array()),
      bytesBefore,
    );
  }
  const tabbed = world({ tabFormatVersion: 2, tabBody: V2_EXPORT_DOC });
  const tabResponse = await exportOf(tabbed, "?format=markdown&tabId=notes");
  assert.equal(tabResponse.status, 409);
  assert.deepEqual(await tabResponse.json(), {
    error: "version_mismatch",
    expectedFormatVersion: 1,
    actualFormatVersion: 2,
    format: "markdown",
  });
  printedHtml.length = 0;
  const tabPdf = await exportOf(tabbed, "?format=pdf&tabId=notes");
  assert.equal(tabPdf.status, 200);
  const tabHtml = printedHtml[printedHtml.length - 1] ?? "";
  assert.match(tabHtml, /Documento v2/);
  assert.equal(tabHtml.includes("Ship the export"), false, "a tab PDF never includes another tab");
});

test("v2 pdf export materializes only deliverable assets and leaves others unavailable", async () => {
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

test("v2 html export escapes content and leaves unauthorized resources unmaterialized", async () => {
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
