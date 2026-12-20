import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { basename } from "node:path";
import zlib from "node:zlib";

import type { PDFDict, PDFDocument, PDFRawStream } from "pdf-lib";

const root = process.env.ARTIFLOW_PRINT_ROOT ?? "/app";

const htmlPdf = await import(`${root}/apps/api/src/adapters/print/html-pdf.ts`);
const chromiumAdapter = await import(`${root}/apps/api/src/adapters/print/chromium.ts`);
const pdfLib = await import("pdf-lib");
const playwright = await import("playwright-core");
const { chromium } = playwright;
const {
  PDFArray: PDFArrayClass,
  PDFDict: PDFDictClass,
  PDFDocument: PDFDocumentClass,
  PDFHexString: PDFHexStringClass,
  PDFName: PDFNameClass,
  PDFRawStream: PDFRawStreamClass,
  PDFRef: PDFRefClass,
  PDFString: PDFStringClass,
} = pdfLib;

const startsWithPdfHeader = (bytes: Uint8Array): boolean =>
  Buffer.from(bytes.subarray(0, 4)).toString("latin1") === "%PDF";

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

const lookup = (context: PDFDocument["context"], object: unknown): unknown =>
  object instanceof PDFRefClass ? context.lookup(object) : object;

const decodeStream = (stream: PDFRawStream): string => {
  const raw = Buffer.from(stream.contents);
  const filter = stream.dict.get(PDFNameClass.of("Filter"));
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
  const resources = lookup(doc.context, pageDict.get(PDFNameClass.of("Resources")));
  if (!(resources instanceof PDFDictClass)) return result;
  const fonts = lookup(doc.context, resources.get(PDFNameClass.of("Font")));
  if (!(fonts instanceof PDFDictClass)) return result;
  for (const [key, value] of fonts.entries()) {
    const name = key.toString().replace(/^\//, "");
    const font = lookup(doc.context, value);
    if (!(font instanceof PDFDictClass)) continue;
    const subtype = font.get(PDFNameClass.of("Subtype"))?.toString();
    const width = subtype === "/Type0" ? 2 : 1;
    const toUnicode = lookup(doc.context, font.get(PDFNameClass.of("ToUnicode")));
    result.set(
      name,
      toUnicode instanceof PDFRawStreamClass ? parseCMap(decodeStream(toUnicode), width) : { width, map: new Map() },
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
  if (!(pageDict instanceof PDFDictClass)) return "";
  const fonts = fontsOfPage(doc, pageDict);
  const contents = lookup(doc.context, pageDict.get(PDFNameClass.of("Contents")));
  const streams: string[] = [];
  if (contents instanceof PDFRawStreamClass) streams.push(decodeStream(contents));
  if (contents instanceof PDFArrayClass) {
    for (let index = 0; index < contents.size(); index += 1) {
      const stream = lookup(doc.context, contents.get(index));
      if (stream instanceof PDFRawStreamClass) streams.push(decodeStream(stream));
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
  const doc = await PDFDocumentClass.load(bytes);
  const pages: string[] = [];
  const annotations: string[] = [];
  for (const page of doc.getPages()) {
    pages.push(textOfPage(doc, page));
    const pageDict = lookup(doc.context, page.node);
    if (!(pageDict instanceof PDFDictClass)) continue;
    const annots = lookup(doc.context, pageDict.get(PDFNameClass.of("Annots")));
    if (!(annots instanceof PDFArrayClass)) continue;
    for (let index = 0; index < annots.size(); index += 1) {
      const annot = lookup(doc.context, annots.get(index));
      if (!(annot instanceof PDFDictClass)) continue;
      const action = lookup(doc.context, annot.get(PDFNameClass.of("A")));
      if (!(action instanceof PDFDictClass)) continue;
      const uri = lookup(doc.context, action.get(PDFNameClass.of("URI")));
      if (uri instanceof PDFStringClass || uri instanceof PDFHexStringClass) annotations.push(uri.decodeText());
    }
  }
  return { pageCount: doc.getPageCount(), pages, annotations };
};

const isHtmlPdfError = (error: unknown, code: string): boolean => {
  if (typeof error !== "object" || error === null) return false;
  return error instanceof htmlPdf.HtmlPdfError && Reflect.get(error, "code") === code;
};

const expectHtmlPdfError = async (promise: Promise<unknown>, code: string): Promise<void> => {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(isHtmlPdfError(error, code), `expected HtmlPdfError ${code}, got ${String(error)}`);
    return true;
  });
};

const chromiumProcessIds = (): number[] => {
  const found: number[] = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    let command = "";
    try {
      command = readFileSync(`/proc/${entry}/cmdline`, "utf8");
    } catch {
      continue;
    }
    if (command.includes("/ms-playwright/") || command.includes("chrome-headless-shell")) found.push(Number(entry));
  }
  return found;
};

const profileDirectories = (): Set<string> =>
  new Set(readdirSync(tmpdir()).filter((name) => name.startsWith("playwright_chromiumdev_profile-")));

const waitFor = async (condition: () => boolean, timeoutMs: number): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return condition();
};

const fontsForChar = (codepoint: string): string[] => {
  const result = spawnSync("fc-list", [`:charset=${codepoint}`, "-f", "%{file}\n"], { encoding: "utf8" });
  assert.equal(result.status, 0, `fc-list failed for ${codepoint}: ${result.stderr}`);
  return result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
};

const startedAt = Date.now();
const rawUid = process.getuid?.();
assert.ok(rawUid !== undefined, "expected a numeric uid");
assert.notEqual(rawUid, 0, `expected an unprivileged uid, got ${String(rawUid)}`);
const uid = rawUid;

const resolution = chromiumAdapter.resolveChromiumTarget();
assert.ok(resolution.ok, resolution.ok ? "" : `chromium resolution failed: ${resolution.reason}`);
assert.equal(resolution.target.source, "playwright");
assert.equal(process.env.PLAYWRIGHT_BROWSERS_PATH, "/ms-playwright");
assert.equal(process.env.ARTIFLOW_PDF_CHROMIUM_SANDBOX, "0");
const executable = chromium.executablePath();
assert.ok(executable.startsWith("/ms-playwright"), `unexpected chromium path: ${executable}`);

const latinFonts = fontsForChar("00f1");
assert.ok(latinFonts.length > 0, "no font covers ñ");
const cjkFonts = fontsForChar("65e5");
assert.ok(
  cjkFonts.some((file) => /noto|cjk|wqy|ipa/i.test(file)),
  `no CJK font covers 日: ${cjkFonts.join(",")}`,
);
const greekFonts = fontsForChar("03b5");
assert.ok(greekFonts.length > 0, "no font covers ε");
const emojiFonts = fontsForChar("1f680");
assert.ok(
  emojiFonts.some((file) => /emoji/i.test(file)),
  `no emoji font covers 🚀: ${emojiFonts.join(",")}`,
);

const printer = htmlPdf.createHtmlPdfPrinter({ timeoutMs: 30_000 });
let documentSummary: { pages: number; bytes: number; durationMs: number } | null = null;
let documentAnnotations: string[] = [];
try {
  const result = await printer.print(printableDocument());
  assert.ok(startsWithPdfHeader(result.pdf));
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
  documentAnnotations = inspected.annotations;
  documentSummary = { pages: inspected.pageCount, bytes: result.pdf.length, durationMs: result.durationMs };
} finally {
  await printer.close();
}

const unsafePrinter = htmlPdf.createHtmlPdfPrinter({ timeoutMs: 5_000 });
try {
  await expectHtmlPdfError(unsafePrinter.print(`<p>ok</p><script>document.title = "x"</script>`), "unsafe_content");
  await expectHtmlPdfError(unsafePrinter.print(`<img src="https://example.com/pixel.png">`), "unsafe_content");
  await expectHtmlPdfError(unsafePrinter.print(`<a href="javascript:alert(1)">x</a>`), "unsafe_content");
  assert.deepEqual(unsafePrinter.stats(), { active: 0, queued: 0, closed: false });
  await unsafePrinter.close();
  await expectHtmlPdfError(unsafePrinter.print(`<p>ok</p>`), "closed");
} finally {
  await unsafePrinter.close();
}

const smallInputPrinter = htmlPdf.createHtmlPdfPrinter({ maxHtmlBytes: 200, timeoutMs: 5_000 });
try {
  await expectHtmlPdfError(smallInputPrinter.print(printableDocument()), "input_too_large");
} finally {
  await smallInputPrinter.close();
}

const smallOutputPrinter = htmlPdf.createHtmlPdfPrinter({ maxPdfBytes: 128, timeoutMs: 30_000 });
try {
  await expectHtmlPdfError(smallOutputPrinter.print(`<p>salida demasiado grande</p>`), "output_too_large");
  assert.deepEqual(smallOutputPrinter.stats(), { active: 0, queued: 0, closed: false });
} finally {
  await smallOutputPrinter.close();
}

assert.throws(
  () => htmlPdf.createHtmlPdfPrinter({ maxConcurrent: 0 }),
  (error: unknown) => isHtmlPdfError(error, "invalid_options"),
);

const unavailablePrinter = htmlPdf.createHtmlPdfPrinter({
  executablePath: "/definitely/missing/chromium",
  timeoutMs: 5_000,
});
try {
  await expectHtmlPdfError(unavailablePrinter.print(`<p>ok</p>`), "unavailable");
} finally {
  await unavailablePrinter.close();
}

const concurrencyPrinter = htmlPdf.createHtmlPdfPrinter({ maxConcurrent: 1, maxQueue: 0, timeoutMs: 30_000 });
try {
  const first = concurrencyPrinter.print(printableDocument(10));
  const second = concurrencyPrinter.print(printableDocument(10));
  await expectHtmlPdfError(second, "busy");
  const result = await first;
  assert.ok(startsWithPdfHeader(result.pdf));
  assert.deepEqual(concurrencyPrinter.stats(), { active: 0, queued: 0, closed: false });
} finally {
  await concurrencyPrinter.close();
}

let networkHits = 0;
const server = http.createServer((_request, response) => {
  networkHits += 1;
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
  const isolatedPrinter = htmlPdf.createHtmlPdfPrinter({ timeoutMs: 30_000 });
  try {
    const result = await isolatedPrinter.print(`<style>@\\69 mport "${url}";</style><p>contenido local</p>`);
    assert.ok(startsWithPdfHeader(result.pdf));
    assert.equal(networkHits, 0);
  } finally {
    await isolatedPrinter.close();
  }
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

const beforeProfiles = profileDirectories();
const timeoutPrinter = htmlPdf.createHtmlPdfPrinter({ timeoutMs: 100 });
try {
  await expectHtmlPdfError(timeoutPrinter.print(printableDocument(8000)), "timeout");
  assert.deepEqual(timeoutPrinter.stats(), { active: 0, queued: 0, closed: false });
} finally {
  await timeoutPrinter.close();
}
const cleanedProcesses = await waitFor(() => chromiumProcessIds().length === 0, 8_000);
const leftoverProcesses = chromiumProcessIds();
assert.ok(
  cleanedProcesses && leftoverProcesses.length === 0,
  `leftover chromium processes: ${leftoverProcesses.join(",")}`,
);
const leftoverProfiles = [...profileDirectories()].filter((name) => !beforeProfiles.has(name));
assert.deepEqual(leftoverProfiles, []);

const recoveryPrinter = htmlPdf.createHtmlPdfPrinter({ timeoutMs: 30_000 });
try {
  const result = await recoveryPrinter.print(`<p>Recuperado tras timeout</p>`);
  assert.ok(startsWithPdfHeader(result.pdf));
} finally {
  await recoveryPrinter.close();
}

const filteredEnvironment = chromiumAdapter.safeChromiumEnvironment({
  PATH: "/usr/bin",
  HOME: "/home/bun",
  TMPDIR: "/tmp",
  LANG: "es_AR.UTF-8",
  DATABASE_URL: "postgres://user:secret@example.test/db",
  ARTIFLOW_AUTH_SECRET: "secret",
  AWS_SECRET_ACCESS_KEY: "secret",
  NODE_OPTIONS: "--inspect",
});
assert.deepEqual(filteredEnvironment, {
  PATH: "/usr/bin",
  HOME: "/home/bun",
  TMPDIR: "/tmp",
  LANG: "es_AR.UTF-8",
});

assert.deepEqual(chromiumProcessIds(), []);
const finalProfiles = [...profileDirectories()].filter((name) => !beforeProfiles.has(name));
assert.deepEqual(finalProfiles, []);

assert.ok(documentSummary !== null);
console.log(
  JSON.stringify({
    ok: true,
    user: process.env.USER ?? String(uid),
    uid,
    platform: process.platform,
    arch: process.arch,
    chromium: { source: resolution.target.source, executable: basename(executable), sandbox: false },
    fonts: {
      latin: basename(latinFonts[0] ?? ""),
      cjk: basename(cjkFonts.find((file) => /noto/i.test(file)) ?? cjkFonts[0] ?? ""),
      greek: basename(greekFonts[0] ?? ""),
      emoji: basename(emojiFonts.find((file) => /emoji/i.test(file)) ?? emojiFonts[0] ?? ""),
    },
    document: documentSummary,
    annotations: documentAnnotations,
    limits: htmlPdf.HTML_PDF_LIMITS,
    cleanup: { chromiumProcesses: 0, leftoverProfiles: 0 },
    totalMs: Date.now() - startedAt,
  }),
);
