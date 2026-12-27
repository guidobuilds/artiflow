import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import zlib from "node:zlib";

import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFString } from "pdf-lib";

import {
  chromiumLaunchArgs,
  chromiumLaunchOptions,
  resolveChromiumTarget,
  safeChromiumEnvironment,
} from "../apps/api/src/adapters/print/chromium.ts";
import { createHtmlPdfPrinter, HtmlPdfError, type HtmlPdfErrorCode } from "../apps/api/src/adapters/print/html-pdf.ts";

const browserUnavailable = (() => {
  const resolution = resolveChromiumTarget();
  return resolution.ok ? null : resolution.reason;
})();

const realPrintOptions = {
  skip: browserUnavailable ?? false,
  timeout: 45_000,
};

const rows = (count: number): string =>
  Array.from({ length: count }, (_, index) => {
    const number = index + 1;
    return `<tr><td>Fila ${number} — dato</td><td>Valor ${number} con acentos: áéíóú</td></tr>`;
  }).join("");

const printableDocument = (rowCount = 120): string => `<!doctype html>
<html lang="es">
<head><meta charset="utf-8"><title>Informe de prueba</title></head>
<body>
<h1>Informe ñandú — 日本語 — Ελληνικά — 🚀</h1>
<p>Primer párrafo con texto seleccionable y <a href="https://example.com/docs?x=1">un enlace visible</a>.</p>
<table>
<thead><tr><th>Columna A</th><th>Columna B</th></tr></thead>
<tbody>${rows(rowCount)}</tbody>
</table>
</body>
</html>`;

const pixelDataUri =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const lookup = (context: PDFDocument["context"], object: unknown): unknown =>
  object instanceof PDFRef ? context.lookup(object) : object;

const decodeStream = (stream: PDFRawStream): string => {
  const raw = Buffer.from(stream.contents);
  const filter = stream.dict.get(PDFName.of("Filter"));
  if (filter?.toString() === "/FlateDecode") return zlib.inflateSync(raw).toString("latin1");
  return raw.toString("latin1");
};

const decodeHexUtf16 = (hex: string): string => {
  const bytes = Buffer.from(hex.replace(/\s+/g, ""), "hex");
  let text = "";
  for (let index = 0; index + 1 < bytes.length; index += 2) {
    text += String.fromCharCode((bytes[index]! << 8) | bytes[index + 1]!);
  }
  return text.startsWith("\uFEFF") ? text.slice(1) : text;
};

const incrementHex = (hex: string, delta: number): string => {
  const value = BigInt(`0x${hex}`) + BigInt(delta);
  return value.toString(16).padStart(hex.length, "0").toUpperCase();
};

type CMap = { readonly width: number; readonly map: Map<string, string> };

const parseCMap = (text: string, fallbackWidth: number): CMap => {
  const map = new Map<string, string>();
  let width = fallbackWidth;
  const codeSpace = /begincodespacerange\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/.exec(text);
  if (codeSpace?.[1] !== undefined) width = Math.max(1, codeSpace[1].length / 2);
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of (block[1] ?? "").matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g)) {
      map.set((pair[1] ?? "").toUpperCase().padStart(width * 2, "0"), decodeHexUtf16(pair[2] ?? ""));
    }
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const range of (block[1] ?? "").matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const low = Number.parseInt(range[1] ?? "0", 16);
      const high = Number.parseInt(range[2] ?? "0", 16);
      const base = range[3] ?? "0";
      for (let code = low; code <= high; code += 1) {
        map.set(
          code
            .toString(16)
            .toUpperCase()
            .padStart(width * 2, "0"),
          decodeHexUtf16(incrementHex(base, code - low)),
        );
      }
    }
  }
  return { width, map };
};

const fontsOfPage = (doc: PDFDocument, pageDict: PDFDict): Map<string, CMap> => {
  const result = new Map<string, CMap>();
  const resources = lookup(doc.context, pageDict.get(PDFName.of("Resources")));
  if (!(resources instanceof PDFDict)) return result;
  const fonts = lookup(doc.context, resources.get(PDFName.of("Font")));
  if (!(fonts instanceof PDFDict)) return result;
  for (const [key, value] of fonts.entries()) {
    const name = key.toString().replace(/^\//, "");
    const font = lookup(doc.context, value);
    if (!(font instanceof PDFDict)) continue;
    const subtype = font.get(PDFName.of("Subtype"))?.toString();
    const width = subtype === "/Type0" ? 2 : 1;
    const toUnicode = lookup(doc.context, font.get(PDFName.of("ToUnicode")));
    result.set(
      name,
      toUnicode instanceof PDFRawStream ? parseCMap(decodeStream(toUnicode), width) : { width, map: new Map() },
    );
  }
  return result;
};

const decodeCodes = (font: CMap | null | undefined, hex: string): string => {
  if (font === null || font === undefined) return "";
  const clean = hex.replace(/\s+/g, "");
  const step = font.width * 2;
  let output = "";
  for (let index = 0; index + step <= clean.length; index += step) {
    const code = clean.slice(index, index + step).toUpperCase();
    output += font.map.get(code) ?? "";
  }
  return output;
};

const textOfPage = (doc: PDFDocument, page: ReturnType<PDFDocument["getPages"]>[number]): string => {
  const pageDict = lookup(doc.context, page.node);
  if (!(pageDict instanceof PDFDict)) return "";
  const fonts = fontsOfPage(doc, pageDict);
  const contents = lookup(doc.context, pageDict.get(PDFName.of("Contents")));
  const streams: string[] = [];
  if (contents instanceof PDFRawStream) streams.push(decodeStream(contents));
  if (contents instanceof PDFArray) {
    for (let index = 0; index < contents.size(); index += 1) {
      const stream = lookup(doc.context, contents.get(index));
      if (stream instanceof PDFRawStream) streams.push(decodeStream(stream));
    }
  }
  const content = streams.join("\n");
  const token =
    /\/Span\s*<<\s*\/ActualText\s*<([0-9A-Fa-f]+)>\s*>>\s*BDC|\bEMC\b|\/([A-Za-z0-9_.-]+)\s+[\d.]+\s+Tf|<([0-9A-Fa-f\s]+)>\s*Tj|\[([^\]]*)\]\s*TJ|\bET\b/g;
  let current: CMap | null = null;
  const actualText: string[] = [];
  let output = "";
  for (const match of content.matchAll(token)) {
    if (match[0].includes("BDC")) {
      actualText.push(decodeHexUtf16(match[1] ?? ""));
    } else if (match[0].trim() === "EMC") {
      actualText.pop();
    } else if (match[0].trim() === "ET") {
      output += "\n";
    } else if (match[2] !== undefined) {
      current = fonts.get(match[2]) ?? null;
    } else if (match[3] !== undefined) {
      output += actualText.length > 0 ? actualText[actualText.length - 1] : decodeCodes(current, match[3]);
    } else if (match[4] !== undefined) {
      for (const hex of match[4].matchAll(/<([0-9A-Fa-f\s]+)>/g)) output += decodeCodes(current, hex[1] ?? "");
    }
  }
  return output;
};

const inspectPdf = async (bytes: Uint8Array) => {
  const doc = await PDFDocument.load(bytes);
  const pages: string[] = [];
  const annotations: string[] = [];
  for (const page of doc.getPages()) {
    pages.push(textOfPage(doc, page));
    const pageDict = lookup(doc.context, page.node);
    if (!(pageDict instanceof PDFDict)) continue;
    const annots = lookup(doc.context, pageDict.get(PDFName.of("Annots")));
    if (!(annots instanceof PDFArray)) continue;
    for (let index = 0; index < annots.size(); index += 1) {
      const annot = lookup(doc.context, annots.get(index));
      if (!(annot instanceof PDFDict)) continue;
      const action = lookup(doc.context, annot.get(PDFName.of("A")));
      if (!(action instanceof PDFDict)) continue;
      const uri = lookup(doc.context, action.get(PDFName.of("URI")));
      if (uri instanceof PDFString || uri instanceof PDFHexString) annotations.push(uri.decodeText());
    }
  }
  return { pageCount: doc.getPageCount(), pages, annotations };
};

const expectHtmlPdfError = async (promise: Promise<unknown>, code: HtmlPdfErrorCode): Promise<void> => {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof HtmlPdfError, `expected HtmlPdfError, got ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  });
};

const profileDirectories = (): Set<string> =>
  new Set(readdirSync(tmpdir()).filter((name) => name.startsWith("playwright_chromiumdev_profile-")));

test("prints Unicode, a multi-page table, selectable text and a URI annotation", realPrintOptions, async (t) => {
  const printer = createHtmlPdfPrinter({ timeoutMs: 30_000 });
  try {
    const started = Date.now();
    const result = await printer.print(printableDocument());
    const elapsed = Date.now() - started;
    assert.ok(result.pdf instanceof Uint8Array);
    assert.equal(Buffer.from(result.pdf.subarray(0, 4)).toString("latin1"), "%PDF");
    const inspected = await inspectPdf(result.pdf);
    assert.ok(inspected.pageCount >= 3, `expected at least 3 pages, got ${inspected.pageCount}`);
    for (const page of inspected.pages) {
      assert.match(page, /Columna A/);
      assert.match(page, /Columna B/);
    }
    const allText = inspected.pages.join("\n");
    for (const needle of [
      "Informe ñandú",
      "日本語",
      "Ελληνικά",
      "🚀",
      "enlace visible",
      "Fila 1 — dato",
      "Fila 120 — dato",
    ]) {
      assert.ok(allText.includes(needle), `missing text in PDF: ${needle}`);
    }
    assert.deepEqual(inspected.annotations, ["https://example.com/docs?x=1"]);
    t.diagnostic(
      `html-pdf cost: ${result.durationMs} ms reported (${elapsed} ms wall), ${inspected.pageCount} pages, ${result.pdf.length} bytes`,
    );
  } finally {
    await printer.close();
  }
});

test("allows self-contained data resources", realPrintOptions, async () => {
  const printer = createHtmlPdfPrinter({ timeoutMs: 30_000 });
  try {
    const html = `<!doctype html><html><head><meta charset="utf-8"></head><body><p>Imagen:</p><img src="${pixelDataUri}" width="1" height="1"></body></html>`;
    const result = await printer.print(html);
    assert.equal(Buffer.from(result.pdf.subarray(0, 4)).toString("latin1"), "%PDF");
    const inspected = await inspectPdf(result.pdf);
    assert.ok(inspected.pages.join("\n").includes("Imagen:"));
  } finally {
    await printer.close();
  }
});

test("rejects invalid and unsafe HTML without starting Chromium", async () => {
  const printer = createHtmlPdfPrinter({ timeoutMs: 5_000 });
  const cases: Array<{ html: string; code: HtmlPdfErrorCode }> = [
    { html: "", code: "invalid_input" },
    { html: "   \n\t", code: "invalid_input" },
    { html: `<p>ok</p><script>document.title = "x"</script>`, code: "unsafe_content" },
    { html: `<p onclick="alert(1)">ok</p>`, code: "unsafe_content" },
    { html: `<iframe src="https://example.com"></iframe>`, code: "unsafe_content" },
    { html: `<meta http-equiv="refresh" content="0;url=https://example.com">`, code: "unsafe_content" },
    { html: `<base href="https://example.com/">`, code: "unsafe_content" },
    { html: `<img src="https://example.com/pixel.png">`, code: "unsafe_content" },
    { html: '<img src="file:///etc/passwd">', code: "unsafe_content" },
    { html: `<a href="javascript:alert(1)">x</a>`, code: "unsafe_content" },
    { html: '<a href="file:///etc/passwd">x</a>', code: "unsafe_content" },
    { html: '<a href="//example.com/x">x</a>', code: "unsafe_content" },
    { html: `<style>@import url("https://example.com/x.css");</style><p>x</p>`, code: "unsafe_content" },
    { html: `<style>body{background:url(https://example.com/x.png)}</style><p>x</p>`, code: "unsafe_content" },
    { html: '<div style="background:url(file:///etc/passwd)">x</div>', code: "unsafe_content" },
    { html: `<img srcset="${pixelDataUri} 1x">`, code: "unsafe_content" },
  ];
  for (const entry of cases) {
    await expectHtmlPdfError(printer.print(entry.html), entry.code);
  }
  assert.deepEqual(printer.stats(), { active: 0, queued: 0, closed: false });
  await printer.close();
  await expectHtmlPdfError(printer.print(`<p>ok</p>`), "closed");
});

test("rejects oversized input before starting Chromium", async () => {
  const printer = createHtmlPdfPrinter({ maxHtmlBytes: 200, timeoutMs: 5_000 });
  await expectHtmlPdfError(printer.print(printableDocument()), "input_too_large");
  assert.equal(printer.stats().active, 0);
  await printer.close();
});

test("reports unavailable Chromium candidates safely", async () => {
  const printer = createHtmlPdfPrinter({ executablePath: "/definitely/missing/chromium", timeoutMs: 5_000 });
  await expectHtmlPdfError(printer.print(`<p>ok</p>`), "unavailable");
  const empty = createHtmlPdfPrinter({ executablePath: "  ", timeoutMs: 5_000 });
  await expectHtmlPdfError(empty.print(`<p>ok</p>`), "unavailable");
  assert.throws(
    () => createHtmlPdfPrinter({ maxConcurrent: 0 }),
    (error: unknown) => {
      return error instanceof HtmlPdfError && error.code === "invalid_options";
    },
  );
});

test("requires the Chromium sandbox and leaves signal handling to the service", () => {
  const options = chromiumLaunchOptions({ source: "playwright" }, 1_000);
  assert.ok(options !== undefined);
  assert.equal(options.chromiumSandbox, true);
  assert.equal(options.handleSIGINT, false);
  assert.equal(options.handleSIGTERM, false);
  assert.equal(options.handleSIGHUP, false);
  assert.ok(chromiumLaunchArgs().every((arg) => arg !== "--no-sandbox"));
});

test("keeps credentials out of the Chromium child environment", () => {
  const environment = safeChromiumEnvironment({
    PATH: "/usr/bin",
    HOME: "/tmp/home",
    TMPDIR: "/tmp",
    LANG: "es_AR.UTF-8",
    DATABASE_URL: "postgres://user:secret@example.test/db",
    ARTIFLOW_AUTH_SECRET: "secret",
    AWS_SECRET_ACCESS_KEY: "secret",
    NODE_OPTIONS: "--inspect",
  });
  assert.deepEqual(environment, {
    PATH: "/usr/bin",
    HOME: "/tmp/home",
    TMPDIR: "/tmp",
    LANG: "es_AR.UTF-8",
  });
});

test("does not contact a local HTTP server for rejected external resources", async () => {
  let hits = 0;
  const server = http.createServer((_request, response) => {
    hits += 1;
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("ok");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  try {
    const address = server.address();
    assert.ok(address !== null && typeof address === "object");
    const url = `http://127.0.0.1:${address.port}/tracker.png`;
    const printer = createHtmlPdfPrinter({ timeoutMs: 5_000 });
    await expectHtmlPdfError(printer.print(`<img src="${url}">`), "unsafe_content");
    await expectHtmlPdfError(printer.print(`<style>@import url("${url}");</style><p>x</p>`), "unsafe_content");
    assert.equal(hits, 0);
    await printer.close();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("blocks network requests that bypass static validation at runtime", realPrintOptions, async () => {
  let hits = 0;
  const server = http.createServer((_request, response) => {
    hits += 1;
    response.writeHead(200, { "content-type": "text/css" });
    response.end("body{color:red}");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  try {
    const address = server.address();
    assert.ok(address !== null && typeof address === "object");
    const url = `http://127.0.0.1:${address.port}/x.css`;
    const printer = createHtmlPdfPrinter({ timeoutMs: 30_000 });
    try {
      const html = `<style>@\\69 mport "${url}";</style><p>contenido local</p>`;
      const result = await printer.print(html);
      assert.equal(Buffer.from(result.pdf.subarray(0, 4)).toString("latin1"), "%PDF");
      assert.equal(hits, 0);
      const inspected = await inspectPdf(result.pdf);
      assert.ok(inspected.pages.join("\n").includes("contenido local"));
    } finally {
      await printer.close();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("enforces output size limits and releases the slot", realPrintOptions, async () => {
  const printer = createHtmlPdfPrinter({ maxPdfBytes: 128, timeoutMs: 30_000 });
  try {
    await expectHtmlPdfError(printer.print(`<p>salida demasiado grande</p>`), "output_too_large");
    assert.deepEqual(printer.stats(), { active: 0, queued: 0, closed: false });
  } finally {
    await printer.close();
  }
});

test("times out a stuck print and cleans up browser state", realPrintOptions, async () => {
  const previousTmpdir = process.env.TMPDIR;
  const ownTmpdir = mkdtempSync(join(tmpdir(), "artiflow-print-timeout-"));
  process.env.TMPDIR = ownTmpdir;
  try {
    for (const timeoutMs of [20, 100, 400]) {
      const printer = createHtmlPdfPrinter({ timeoutMs });
      try {
        await expectHtmlPdfError(printer.print(printableDocument(8000)), "timeout");
        assert.deepEqual(printer.stats(), { active: 0, queued: 0, closed: false });
        assert.deepEqual([...profileDirectories()], [], `no Chromium profile is left after a ${timeoutMs} ms timeout`);
      } finally {
        await printer.close();
      }
    }
  } finally {
    if (previousTmpdir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previousTmpdir;
    rmSync(ownTmpdir, { recursive: true, force: true });
  }
  const healthy = createHtmlPdfPrinter({ timeoutMs: 30_000 });
  try {
    const result = await healthy.print(`<p>Recuperado tras timeout</p>`);
    assert.equal(Buffer.from(result.pdf.subarray(0, 4)).toString("latin1"), "%PDF");
  } finally {
    await healthy.close();
  }
});

test("bounds concurrency and rejects overflow while queuing within the limit", realPrintOptions, async () => {
  const rejecting = createHtmlPdfPrinter({ maxConcurrent: 1, maxQueue: 0, timeoutMs: 30_000 });
  try {
    const first = rejecting.print(printableDocument(10));
    const second = rejecting.print(printableDocument(10));
    await expectHtmlPdfError(second, "busy");
    const result = await first;
    assert.equal(Buffer.from(result.pdf.subarray(0, 4)).toString("latin1"), "%PDF");
    assert.deepEqual(rejecting.stats(), { active: 0, queued: 0, closed: false });
  } finally {
    await rejecting.close();
  }
  const queued = createHtmlPdfPrinter({ maxConcurrent: 1, maxQueue: 1, timeoutMs: 30_000 });
  try {
    const first = queued.print(printableDocument(10));
    const second = queued.print(printableDocument(10));
    const third = queued.print(printableDocument(10));
    await expectHtmlPdfError(third, "busy");
    assert.equal(queued.stats().active, 1);
    assert.equal(queued.stats().queued, 1);
    const results = await Promise.all([first, second]);
    for (const result of results) {
      assert.equal(Buffer.from(result.pdf.subarray(0, 4)).toString("latin1"), "%PDF");
    }
    assert.deepEqual(queued.stats(), { active: 0, queued: 0, closed: false });
  } finally {
    await queued.close();
  }
});
