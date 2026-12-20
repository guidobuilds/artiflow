import zlib from "node:zlib";

import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFString } from "pdf-lib";

export type PdfLinkAnnotation = {
  readonly pageIndex: number;
  readonly uri: string | null;
  readonly dest: string | null;
};

export type PdfRect = {
  readonly pageIndex: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export type PdfInspection = {
  readonly pageCount: number;
  readonly pages: readonly string[];
  readonly annotations: readonly PdfLinkAnnotation[];
  readonly destinations: ReadonlyMap<string, number>;
  readonly rects: readonly PdfRect[];
};

type CMap = { readonly width: number; readonly map: ReadonlyMap<string, string> };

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

const pageContents = (doc: PDFDocument, pageDict: PDFDict): string => {
  const contents = lookup(doc.context, pageDict.get(PDFName.of("Contents")));
  const streams: string[] = [];
  if (contents instanceof PDFRawStream) streams.push(decodeStream(contents));
  if (contents instanceof PDFArray) {
    for (let index = 0; index < contents.size(); index += 1) {
      const stream = lookup(doc.context, contents.get(index));
      if (stream instanceof PDFRawStream) streams.push(decodeStream(stream));
    }
  }
  return streams.join("\n");
};

const textOfContent = (content: string, fonts: Map<string, CMap>): string => {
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

const rectsOf = (content: string, pageIndex: number): PdfRect[] => {
  const rects: PdfRect[] = [];
  for (const match of content.matchAll(
    /(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+re\b/g,
  )) {
    rects.push({
      pageIndex,
      x: Number(match[1]),
      y: Number(match[2]),
      width: Number(match[3]),
      height: Number(match[4]),
    });
  }
  return rects;
};

const destinationsOf = (doc: PDFDocument): Map<string, number> => {
  const result = new Map<string, number>();
  const pageTags = new Map<string, number>();
  const pages = doc.getPages();
  for (let index = 0; index < pages.length; index += 1) {
    const tag = pages[index]?.ref.tag;
    if (tag !== undefined) pageTags.set(tag, index);
  }
  const rawDests =
    lookup(doc.context, doc.catalog.get(PDFName.of("Dests"))) ??
    (() => {
      const names = lookup(doc.context, doc.catalog.get(PDFName.of("Names")));
      return names instanceof PDFDict ? lookup(doc.context, names.get(PDFName.of("Dests"))) : undefined;
    })();
  const register = (name: string, value: unknown): void => {
    if (!(value instanceof PDFArray) || value.size() === 0) return;
    const target = value.get(0);
    if (!(target instanceof PDFRef)) return;
    const pageIndex = pageTags.get(target.tag);
    if (pageIndex !== undefined) result.set(name, pageIndex);
  };
  if (rawDests instanceof PDFDict) {
    for (const [key, value] of rawDests.entries())
      register(key.toString().replace(/^\//, ""), lookup(doc.context, value));
  }
  return result;
};

export async function inspectPdf(bytes: Uint8Array): Promise<PdfInspection> {
  const doc = await PDFDocument.load(bytes);
  const pages: string[] = [];
  const annotations: PdfLinkAnnotation[] = [];
  const rects: PdfRect[] = [];
  const pageList = doc.getPages();
  for (let pageIndex = 0; pageIndex < pageList.length; pageIndex += 1) {
    const pageDict = lookup(doc.context, pageList[pageIndex]!.node);
    if (!(pageDict instanceof PDFDict)) continue;
    const content = pageContents(doc, pageDict);
    pages.push(textOfContent(content, fontsOfPage(doc, pageDict)));
    rects.push(...rectsOf(content, pageIndex));
    const annots = lookup(doc.context, pageDict.get(PDFName.of("Annots")));
    if (!(annots instanceof PDFArray)) continue;
    for (let index = 0; index < annots.size(); index += 1) {
      const annot = lookup(doc.context, annots.get(index));
      if (!(annot instanceof PDFDict)) continue;
      const action = lookup(doc.context, annot.get(PDFName.of("A")));
      let uri: string | null = null;
      if (action instanceof PDFDict) {
        const raw = lookup(doc.context, action.get(PDFName.of("URI")));
        if (raw instanceof PDFString || raw instanceof PDFHexString) uri = raw.decodeText();
      }
      const dest = annot.get(PDFName.of("Dest"));
      const destName = dest instanceof PDFName ? dest.toString().replace(/^\//, "") : null;
      annotations.push({ pageIndex, uri, dest: destName });
    }
  }
  return { pageCount: doc.getPageCount(), pages, annotations, destinations: destinationsOf(doc), rects };
}
