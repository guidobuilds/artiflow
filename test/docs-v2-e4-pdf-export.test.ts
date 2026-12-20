import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { resolveChromiumTarget } from "../apps/api/src/adapters/print/chromium.ts";
import { createDocumentExportApp } from "../apps/api/src/routes/export.ts";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import type { EditingOptions } from "../apps/api/src/routes/editing.ts";
import type { DocumentStore } from "../apps/api/src/domain/documents/service.ts";
import { newRevisionStorageKey } from "../apps/api/src/domain/storage/artifact-store.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { inspectPdf } from "./helpers/pdf-inspect.ts";

const OWNER_ID = randomUUID();
const DOCUMENT_ID = randomUUID();
const DASHBOARD_ORIGIN = "https://dashboard.test";
const BROWSER_UNAVAILABLE = (() => {
  const resolution = resolveChromiumTarget();
  return resolution.ok ? false : resolution.reason;
})();

const rows = (count: number): string =>
  Array.from({ length: count }, (_, index) => {
    const number = index + 1;
    const accent = number % 2 === 0 ? "Árbol" : "汉";
    return `| Fila ${number} ${accent} | Estado ${number} | ${number},50 € |`;
  }).join("\n");

const MARKDOWN = `# Informe sintético

Texto con acentos: Árbol, cañón, pingüino, 漢字, العربية, हिन्दी, Ελληνικά y 🎯.

Ver [docs](https://example.com/docs?x=1) y [detalles](#detalles). Enlace [malo](javascript:alert(1)).

| Columna A | Columna B | Importe |
| :--- | :---: | ---: |
${rows(120)}

## Detalles

Final Unicode: 日本語, 한국어 y ✓.
`;

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const nodeId = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const v2Document = (rowCount: number): string => {
  let next = 10;
  const mint = (): string => nodeId((next += 1));
  const cell = (tag: "tableHeader" | "tableCell", text: string) => ({
    type: tag,
    attrs: { nodeId: mint() },
    content: [{ type: "paragraph", attrs: { nodeId: mint() }, content: [{ type: "text", text }] }],
  });
  const row = (header: boolean, number: number) => ({
    type: "tableRow",
    attrs: { nodeId: mint() },
    content: [
      cell(header ? "tableHeader" : "tableCell", header ? "Columna A" : `Fila ${number} Árbol 漢`),
      cell(header ? "tableHeader" : "tableCell", header ? "Columna B" : `Valor ${number} €`),
    ],
  });
  return JSON.stringify({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "heading",
          attrs: { nodeId: nodeId(1), level: 1 },
          content: [{ type: "text", text: "Informe v2 sintético" }],
        },
        {
          type: "paragraph",
          attrs: { nodeId: nodeId(2) },
          content: [
            { type: "text", text: "Ver " },
            {
              type: "text",
              text: "docs",
              marks: [{ type: "link", attrs: { href: "https://example.com/docs?x=1", title: null } }],
            },
            { type: "text", text: " y Unicode: العربية हिन्दी Ελληνικά 🎯." },
          ],
        },
        {
          type: "table",
          attrs: {
            nodeId: nodeId(3),
            columns: [
              { key: "a", label: "Columna A", type: "text", formula: null, alignment: "left" },
              { key: "b", label: "Columna B", type: "text", formula: null, alignment: "left" },
            ],
          },
          content: [row(true, 0), ...Array.from({ length: rowCount }, (_, index) => row(false, index + 1))],
        },
      ],
    },
  });
};

const v2MathDocument = (): string =>
  JSON.stringify({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "heading",
          attrs: { nodeId: nodeId(1), level: 1 },
          content: [{ type: "text", text: "Fórmulas benignas" }],
        },
        {
          type: "paragraph",
          attrs: { nodeId: nodeId(2) },
          content: [
            { type: "text", text: "Inline " },
            {
              type: "mathInline",
              attrs: { nodeId: nodeId(3), source: "\\text{ online=up}" },
            },
            { type: "text", text: " fin." },
          ],
        },
        {
          type: "mathBlock",
          attrs: { nodeId: nodeId(4), source: "\\text{ online=up} + \\frac{a}{b}" },
        },
      ],
    },
  });

const pinned = (text: string): { storageKey: string; sha256: string; bytes: Uint8Array } => {
  const bytes = Buffer.from(text);
  return { storageKey: newRevisionStorageKey(), sha256: digestOf(bytes), bytes };
};

const auth = {
  api: { getSession: async () => ({ user: { id: OWNER_ID } }) },
} as unknown as EditingOptions["auth"];

function exportAppWith(markdown: string, formatVersion = 1) {
  const main = pinned(markdown);
  const { store, driver } = memoryStore();
  driver.seed(main.storageKey, main.bytes);
  const row = {
    id: DOCUMENT_ID,
    ownerId: OWNER_ID,
    kind: "markdown",
    title: "Informe PDF",
    revisionId: randomUUID(),
    revisionNumber: 1,
    storageKey: main.storageKey,
    sha256: main.sha256,
    publishedSeq: 1,
    formatVersion,
    access: "owner",
  };
  const documents = {
    readDraft: async () => null,
    readTabs: async () => [],
  } as unknown as DocumentStore;
  const database = {
    db: {
      select: () => {
        let joins = 0;
        const chain = {
          from: () => chain,
          leftJoin: () => {
            joins += 1;
            return chain;
          },
          where: () => Promise.resolve(joins > 0 ? [row] : []),
        };
        return chain;
      },
    },
  } as unknown as Database;
  return createDocumentExportApp({
    database,
    auth,
    store,
    publicOrigin: DASHBOARD_ORIGIN,
    documentStore: documents,
  });
}

type PrintService = { readonly socketPath: string; readonly stop: () => Promise<void> };

const startPrintService = async (): Promise<PrintService> => {
  const directory = mkdtempSync(join(tmpdir(), "artiflow-e4-print-"));
  const socketPath = join(directory, "print.sock");
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    LANG: process.env.LANG,
    ARTIFLOW_PRINT_SOCKET: socketPath,
  };
  const child: ChildProcess = spawn(process.execPath, ["apps/api/src/adapters/print/service.ts"], {
    cwd: process.cwd(),
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
  });
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`print service exited ${child.exitCode}: ${output}`);
    if (existsSync(socketPath) && output.includes("print service: ready")) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!existsSync(socketPath)) {
    child.kill("SIGKILL");
    rmSync(directory, { recursive: true, force: true });
    throw new Error(`print service did not become ready: ${output}`);
  }
  return {
    socketPath,
    stop: async () => {
      if (child.exitCode === null) {
        child.kill("SIGTERM");
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            child.kill("SIGKILL");
            resolve();
          }, 5_000);
          child.once("exit", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      rmSync(directory, { recursive: true, force: true });
    },
  };
};

test(
  "the real export route prints a faithful PDF with multipage table geometry, repeated headers, Unicode, selectable text and clickable links",
  { skip: BROWSER_UNAVAILABLE, timeout: 180_000 },
  async (t) => {
    const service = await startPrintService();
    const previous = process.env.ARTIFLOW_PRINT_SOCKET;
    process.env.ARTIFLOW_PRINT_SOCKET = service.socketPath;
    try {
      const app = exportAppWith(MARKDOWN);
      const started = Date.now();
      const response = await app.request(`/api/artifacts/${DOCUMENT_ID}/export?format=pdf`, {
        headers: { origin: DASHBOARD_ORIGIN },
      });
      const elapsedMs = Date.now() - started;
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get("content-type"), "application/pdf");
      assert.match(response.headers.get("content-disposition") ?? "", /^attachment; filename="informe-pdf\.pdf";/);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const bytes = new Uint8Array(await response.arrayBuffer());
      assert.equal(Buffer.from(bytes.subarray(0, 4)).toString("latin1"), "%PDF");
      const inspected = await inspectPdf(bytes);
      assert.ok(inspected.pageCount >= 2, `expected multiple pages, got ${inspected.pageCount}`);
      const allText = inspected.pages.join("\n");
      for (const expected of [
        "Informe sintético",
        "Árbol",
        "漢字",
        "🎯",
        "Fila 1",
        "Fila 120",
        "Final Unicode",
        "日本語",
        "한국어",
        "Ελληνικά",
      ]) {
        assert.ok(allText.includes(expected), `missing PDF text: ${expected}`);
      }
      assert.match(allText, /[\u0600-\u06FF]/, "Arabic text survives in the PDF");
      assert.match(allText, /[\u0900-\u097F]/, "Devanagari text survives in the PDF");
      assert.equal(allText.includes("| --- |"), false, "markdown table dividers are not drawn");
      assert.doesNotMatch(allText, /Fila 1\s*\|/, "table rows are not raw pipe text");
      for (const page of inspected.pages.slice(0, -1)) {
        assert.ok(page.includes("Columna A"), "the table header repeats on each page");
        assert.ok(page.includes("Columna B"), "the table header repeats on each page");
      }
      const borderRects = inspected.rects.filter((rect) => rect.width <= 2 || rect.height <= 2);
      assert.ok(borderRects.length >= 40, `expected table border geometry, got ${borderRects.length}`);
      const verticalX = new Set(
        borderRects.filter((rect) => rect.width <= 2 && rect.height >= 10).map((rect) => Math.round(rect.x)),
      );
      const horizontalY = new Set(
        borderRects.filter((rect) => rect.height <= 2 && rect.width >= 10).map((rect) => Math.round(rect.y)),
      );
      assert.ok(verticalX.size >= 3, `expected three table columns, got x=${[...verticalX].join(",")}`);
      assert.ok(horizontalY.size >= 10, `expected table row geometry, got ${horizontalY.size} rows`);
      const external = inspected.annotations.find((entry) => entry.uri === "https://example.com/docs?x=1");
      assert.ok(external !== undefined, "external links become URI annotations");
      assert.equal(external.pageIndex, 0);
      const internal = inspected.annotations.find((entry) => entry.dest === "detalles");
      assert.ok(internal !== undefined, "internal links become destination annotations");
      const targetPage = inspected.destinations.get("detalles");
      assert.ok(targetPage !== undefined, "the named destination is registered");
      assert.ok(targetPage > internal.pageIndex, "the destination resolves to a later page");
      assert.equal(
        inspected.annotations.some((entry) => (entry.uri ?? "").startsWith("javascript:")),
        false,
      );
      t.diagnostic(
        `e4 pdf export: ${elapsedMs} ms wall, ${bytes.length} bytes, ${inspected.pageCount} pages, ${inspected.annotations.length} annots, rss ${Math.round(process.memoryUsage().rss / 1024 / 1024)} MB`,
      );
    } finally {
      if (previous === undefined) delete process.env.ARTIFLOW_PRINT_SOCKET;
      else process.env.ARTIFLOW_PRINT_SOCKET = previous;
      await service.stop();
    }
  },
);

test(
  "the real export route prints a v2 document through the shared reading renderer with multipage table geometry and URI links",
  { skip: BROWSER_UNAVAILABLE, timeout: 180_000 },
  async (t) => {
    const service = await startPrintService();
    const previous = process.env.ARTIFLOW_PRINT_SOCKET;
    process.env.ARTIFLOW_PRINT_SOCKET = service.socketPath;
    try {
      const app = exportAppWith(v2Document(60), 2);
      const started = Date.now();
      const response = await app.request(`/api/artifacts/${DOCUMENT_ID}/export?format=pdf`, {
        headers: { origin: DASHBOARD_ORIGIN },
      });
      const elapsedMs = Date.now() - started;
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get("content-type"), "application/pdf");
      assert.equal(response.headers.get("cache-control"), "no-store");
      const bytes = new Uint8Array(await response.arrayBuffer());
      assert.equal(Buffer.from(bytes.subarray(0, 4)).toString("latin1"), "%PDF");
      const inspected = await inspectPdf(bytes);
      assert.ok(inspected.pageCount >= 2, `expected multiple pages, got ${inspected.pageCount}`);
      const allText = inspected.pages.join("\n");
      for (const expected of ["Informe v2 sintético", "Columna A", "Fila 1", "Fila 60", "Árbol", "漢", "Ελληνικά"]) {
        assert.ok(allText.includes(expected), `missing v2 PDF text: ${expected}`);
      }
      assert.match(allText, /[\u0600-\u06FF]/, "Arabic v2 text survives");
      assert.match(allText, /[\u0900-\u097F]/, "Devanagari v2 text survives");
      assert.equal(allText.includes("| --- |"), false);
      assert.doesNotMatch(allText, /Fila 1\s*\|/, "v2 table rows are not raw pipe text");
      for (const page of inspected.pages.slice(0, -1)) {
        assert.ok(page.includes("Columna A"), "the v2 table header repeats on each page");
      }
      const borderRects = inspected.rects.filter((rect) => rect.width <= 2 || rect.height <= 2);
      assert.ok(borderRects.length >= 40, `expected v2 table borders, got ${borderRects.length}`);
      const external = inspected.annotations.find((entry) => entry.uri === "https://example.com/docs?x=1");
      assert.ok(external !== undefined, "v2 external links become URI annotations");
      assert.equal(external.pageIndex, 0);
      assert.equal(
        inspected.annotations.some((entry) => (entry.uri ?? "").startsWith("javascript:")),
        false,
      );
      t.diagnostic(
        `e4 v2 pdf export: ${elapsedMs} ms wall, ${bytes.length} bytes, ${inspected.pageCount} pages, ${inspected.annotations.length} annots, rss ${Math.round(process.memoryUsage().rss / 1024 / 1024)} MB`,
      );
    } finally {
      if (previous === undefined) delete process.env.ARTIFLOW_PRINT_SOCKET;
      else process.env.ARTIFLOW_PRINT_SOCKET = previous;
      await service.stop();
    }
  },
);

test(
  "the real export route prints benign math whose source contains space+on*= without a false event handler rejection",
  { skip: BROWSER_UNAVAILABLE, timeout: 180_000 },
  async (t) => {
    const service = await startPrintService();
    const previous = process.env.ARTIFLOW_PRINT_SOCKET;
    process.env.ARTIFLOW_PRINT_SOCKET = service.socketPath;
    try {
      const app = exportAppWith(v2MathDocument(), 2);
      const htmlResponse = await app.request(`/api/artifacts/${DOCUMENT_ID}/export?format=html`, {
        headers: { origin: DASHBOARD_ORIGIN },
      });
      assert.equal(htmlResponse.status, 200, await htmlResponse.clone().text());
      const html = await htmlResponse.text();
      assert.ok(html.includes("<math "), "HTML export contains static MathML");
      assert.equal(html.includes("&lt;math "), false);
      const started = Date.now();
      const response = await app.request(`/api/artifacts/${DOCUMENT_ID}/export?format=pdf`, {
        headers: { origin: DASHBOARD_ORIGIN },
      });
      const elapsedMs = Date.now() - started;
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get("content-type"), "application/pdf");
      const bytes = new Uint8Array(await response.arrayBuffer());
      assert.equal(Buffer.from(bytes.subarray(0, 4)).toString("latin1"), "%PDF");
      const inspected = await inspectPdf(bytes);
      const allText = inspected.pages.join("\n");
      assert.ok(allText.includes("Fórmulas benignas"), "PDF keeps the document heading");
      assert.ok(allText.includes("online=up"), "PDF keeps the benign math text");
      t.diagnostic(`math alttext pdf export: ${elapsedMs} ms wall, ${bytes.length} bytes`);
    } finally {
      if (previous === undefined) delete process.env.ARTIFLOW_PRINT_SOCKET;
      else process.env.ARTIFLOW_PRINT_SOCKET = previous;
      await service.stop();
    }
  },
);

test("the export route reports an unavailable print service instead of falling back to a silent renderer", async () => {
  const directory = mkdtempSync(join(tmpdir(), "artiflow-e4-missing-"));
  const missing = join(directory, "missing.sock");
  const previous = process.env.ARTIFLOW_PRINT_SOCKET;
  process.env.ARTIFLOW_PRINT_SOCKET = missing;
  try {
    const app = exportAppWith("# Sin servicio\n\nTexto.\n");
    const response = await app.request(`/api/artifacts/${DOCUMENT_ID}/export?format=pdf`, {
      headers: { origin: DASHBOARD_ORIGIN },
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "pdf_unavailable" });
  } finally {
    if (previous === undefined) delete process.env.ARTIFLOW_PRINT_SOCKET;
    else process.env.ARTIFLOW_PRINT_SOCKET = previous;
    rmSync(directory, { recursive: true, force: true });
  }
});
