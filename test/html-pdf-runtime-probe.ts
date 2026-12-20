import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import zlib from "node:zlib";

import type { PDFDict, PDFDocument, PDFRawStream } from "pdf-lib";

const root = process.env.ARTIFLOW_PRINT_ROOT ?? "/app";

const client = await import(`${root}/apps/api/src/adapters/print/client.ts`);
const chromiumAdapter = await import(`${root}/apps/api/src/adapters/print/chromium.ts`);
const contract = await import(`${root}/apps/api/src/adapters/print/contract.ts`);
const pdfLib = await import("pdf-lib");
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
const { createPrintClient, HtmlPdfError } = client;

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

const errorCode = (error: unknown): unknown =>
  typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;

const expectCode = async (promise: Promise<unknown>, code: string): Promise<void> => {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof HtmlPdfError, `expected HtmlPdfError ${code}, got ${String(error)}`);
    assert.equal(errorCode(error), code);
    return true;
  });
};

const startedAt = Date.now();
const rawUid = process.getuid?.();
assert.ok(rawUid !== undefined, "expected a numeric uid");
assert.notEqual(rawUid, 0, `expected an unprivileged uid, got ${String(rawUid)}`);
const uid = rawUid;

const socketPath = process.env.ARTIFLOW_PRINT_SOCKET ?? contract.PRINT_SOCKET_DEFAULT;
assert.equal(socketPath, contract.PRINT_SOCKET_DEFAULT);
assert.ok(existsSync(socketPath), `print socket missing at ${socketPath}`);
assert.ok(statSync(socketPath).isSocket(), `print socket path is not a socket: ${socketPath}`);

assert.equal(process.env.ARTIFLOW_PDF_CHROMIUM_SANDBOX, undefined);
assert.equal(process.env.PLAYWRIGHT_BROWSERS_PATH, undefined);
assert.equal(existsSync("/ms-playwright"), false, "the API image must not ship Chromium");
const resolution = chromiumAdapter.resolveChromiumTarget();
assert.equal(resolution.ok, false, "the API image must not resolve a Chromium executable");
assert.ok(
  chromiumAdapter.chromiumLaunchArgs().every((arg: string) => arg !== "--no-sandbox"),
  "Chromium must never launch with --no-sandbox",
);
const launch = chromiumAdapter.chromiumLaunchOptions({ source: "playwright" }, 1_000);
assert.equal(launch.chromiumSandbox, true);

const printer = createPrintClient({ timeoutMs: 30_000 });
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

const unsafePrinter = createPrintClient({ timeoutMs: 10_000 });
try {
  await expectCode(unsafePrinter.print(""), "invalid_input");
  await expectCode(unsafePrinter.print(`<p>ok</p><script>document.title = "x"</script>`), "unsafe_content");
  await expectCode(unsafePrinter.print(`<img src="https://example.com/pixel.png">`), "unsafe_content");
  await expectCode(unsafePrinter.print(`<a href="javascript:alert(1)">x</a>`), "unsafe_content");
  assert.deepEqual(unsafePrinter.stats(), { active: 0, queued: 0, closed: false });
  await unsafePrinter.close();
  await expectCode(unsafePrinter.print(`<p>ok</p>`), "closed");
} finally {
  await unsafePrinter.close();
}

const smallClientPrinter = createPrintClient({ maxHtmlBytes: 200, timeoutMs: 10_000 });
try {
  await expectCode(smallClientPrinter.print(printableDocument()), "input_too_large");
} finally {
  await smallClientPrinter.close();
}

const protocolPrinter = createPrintClient({
  maxHtmlBytes: contract.HTML_PDF_LIMIT_CEILINGS.maxHtmlBytes,
  timeoutMs: 20_000,
});
try {
  const oversized = `<p>${"x".repeat(contract.HTML_PDF_LIMITS.maxHtmlBytes)}</p>`;
  await expectCode(protocolPrinter.print(oversized), "input_too_large");
  assert.deepEqual(protocolPrinter.stats(), { active: 0, queued: 0, closed: false });
} finally {
  await protocolPrinter.close();
}

const responseLimitPrinter = createPrintClient({ maxResponseBytes: 512, timeoutMs: 20_000 });
try {
  await expectCode(responseLimitPrinter.print(`<p>salida demasiado grande</p>`), "output_too_large");
  assert.deepEqual(responseLimitPrinter.stats(), { active: 0, queued: 0, closed: false });
} finally {
  await responseLimitPrinter.close();
}

assert.throws(
  () => createPrintClient({ maxHtmlBytes: 0 }),
  (error: unknown) => error instanceof HtmlPdfError && errorCode(error) === "invalid_options",
);
assert.throws(
  () => createPrintClient({ socketPath: "  " }),
  (error: unknown) => error instanceof HtmlPdfError && errorCode(error) === "invalid_options",
);

const concurrencyPrinter = createPrintClient({ timeoutMs: 45_000 });
try {
  const requests = Array.from({ length: 7 }, () => concurrencyPrinter.print(printableDocument(600)));
  const settled = await Promise.allSettled(requests);
  const fulfilled = settled.filter((entry) => entry.status === "fulfilled");
  const rejected = settled.filter((entry) => entry.status === "rejected");
  assert.ok(rejected.length >= 1, "expected the print queue to reject overflow");
  for (const entry of fulfilled) {
    assert.ok(entry.status === "fulfilled" && startsWithPdfHeader(entry.value.pdf));
  }
  for (const entry of rejected) {
    assert.equal(entry.status, "rejected");
    const reason = (entry as PromiseRejectedResult).reason;
    assert.ok(reason instanceof HtmlPdfError, `unexpected rejection: ${String(reason)}`);
    assert.equal(errorCode(reason), "busy");
  }
  assert.deepEqual(concurrencyPrinter.stats(), { active: 0, queued: 0, closed: false });
} finally {
  await concurrencyPrinter.close();
}

const timeoutPrinter = createPrintClient({ timeoutMs: 100 });
try {
  await expectCode(timeoutPrinter.print(printableDocument(3000)), "timeout");
  assert.deepEqual(timeoutPrinter.stats(), { active: 0, queued: 0, closed: false });
} finally {
  await timeoutPrinter.close();
}

const recoveryPrinter = createPrintClient({ timeoutMs: 45_000 });
try {
  const result = await recoveryPrinter.print(`<p>Recuperado tras timeout</p>`);
  assert.ok(startsWithPdfHeader(result.pdf));
} finally {
  await recoveryPrinter.close();
}

assert.ok(documentSummary !== null);
console.log(
  JSON.stringify({
    ok: true,
    user: process.env.USER ?? String(uid),
    uid,
    platform: process.platform,
    arch: process.arch,
    apiImage: {
      chromiumExecutableAbsent: true,
      sandboxDisabledEnv: false,
      playwrightPathAbsent: true,
    },
    socketPath,
    document: documentSummary,
    annotations: documentAnnotations,
    limits: contract.HTML_PDF_LIMITS,
    totalMs: Date.now() - startedAt,
  }),
);
