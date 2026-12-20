import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";

import { createDocumentExportApp } from "../apps/api/src/routes/export.ts";
import type { EditingOptions } from "../apps/api/src/routes/editing.ts";
import type { DocumentStore, TabRecord } from "../apps/api/src/domain/documents/service.ts";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { newRevisionStorageKey, type ArtifactStore } from "../apps/api/src/domain/storage/artifact-store.ts";
import { memoryStore, type MemoryDriver } from "./helpers/storage-fakes.ts";

const OWNER_ID = randomUUID();
const DOCUMENT_ID = randomUUID();
const NOTES_REVISION_ID = randomUUID();
const DASHBOARD_ORIGIN = "https://dashboard.test";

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
  const database = {
    db: {
      select: () => {
        const joins = { count: 0 };
        const chain = {
          from: () => chain,
          leftJoin: () => {
            joins.count += 1;
            return chain;
          },
          where: () => Promise.resolve(joins.count > 0 ? gateRows : revisionRows),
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

const appOf = (world: World) =>
  createDocumentExportApp({
    database: world.database,
    auth: sessionAuth,
    store: world.store,
    publicOrigin: DASHBOARD_ORIGIN,
    documentStore: world.documents,
  });

const exportOf = (world: World, query: string) =>
  appOf(world).request(`/api/artifacts/${DOCUMENT_ID}/export${query}`, {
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

test("pdf export returns bytes that start with the pdf signature", async () => {
  const response = await exportOf(world(), "?format=pdf");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/pdf");
  assert.equal((await bodyBytes(response)).subarray(0, 4).toString("latin1"), "%PDF");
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

test("a v2 revision renders html from the shared reader and refuses other formats typed", async () => {
  for (const format of ["markdown", "text", "html", "docx", "pdf"]) {
    const scoped = world({ mainFormatVersion: 2, mainBody: V2_EXPORT_DOC });
    const bytesBefore = Buffer.from(
      scoped.driver.objects.get(scoped.row.storageKey as string)?.bytes ?? new Uint8Array(),
    );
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
