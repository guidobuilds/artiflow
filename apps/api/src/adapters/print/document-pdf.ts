import type { VersionedDocumentContent } from "@artiflow/domain/doc-readers";
import {
  renderDocHtmlDocument,
  type DocReadingBuildOptions,
  type DocReadingRenderOptions,
} from "@artiflow/domain/doc-render";
import { docSpecializedRenderOptions } from "@artiflow/domain/doc-specialized";

import { HTML_PDF_LIMITS, HtmlPdfError, type HtmlPdfPrinter } from "./client.ts";

export type DocumentPdfHtmlInput = {
  readonly document: VersionedDocumentContent;
  readonly title: string;
  readonly tabId?: string;
  readonly resolveImage?: DocReadingRenderOptions["resolveImage"];
  readonly resolveInternalRef?: DocReadingRenderOptions["resolveInternalRef"];
  readonly resolveLink?: DocReadingRenderOptions["resolveLink"];
  readonly tabs?: DocReadingBuildOptions["tabs"];
  readonly allowedTabIds?: DocReadingBuildOptions["allowedTabIds"];
};

export type DocumentPdfHtmlResult =
  | { readonly ok: true; readonly html: string }
  | { readonly ok: false; readonly reason: string; readonly pointer?: string };

export type DocumentPdfPrintResult = {
  readonly pdf: Uint8Array;
  readonly durationMs: number;
  readonly wallMs: number;
  readonly htmlBytes: number;
};

export type PdfFailure = {
  readonly status: 413 | 500 | 503 | 504;
  readonly body: Record<string, unknown>;
};

export const dataUrlOf = (contentType: string, bytes: Uint8Array): string =>
  `data:${contentType};base64,${Buffer.from(bytes).toString("base64")}`;

export function renderDocumentHtmlForPrint(input: DocumentPdfHtmlInput): DocumentPdfHtmlResult {
  const rendered = renderDocHtmlDocument(input.document, {
    title: input.title,
    mode: "print",
    ...(input.resolveImage === undefined ? {} : { resolveImage: input.resolveImage }),
    ...(input.resolveInternalRef === undefined ? {} : { resolveInternalRef: input.resolveInternalRef }),
    ...(input.resolveLink === undefined ? {} : { resolveLink: input.resolveLink }),
    ...docSpecializedRenderOptions(),
    ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
    ...(input.tabs === undefined ? {} : { tabs: input.tabs }),
    ...(input.allowedTabIds === undefined ? {} : { allowedTabIds: input.allowedTabIds }),
  });
  if (!rendered.ok) {
    return {
      ok: false,
      reason: rendered.error.reason,
      ...(rendered.error.pointer === undefined ? {} : { pointer: rendered.error.pointer }),
    };
  }
  return { ok: true, html: rendered.value.html };
}

export async function renderDocumentPdf(
  printer: HtmlPdfPrinter,
  input: DocumentPdfHtmlInput,
): Promise<DocumentPdfPrintResult> {
  const html = renderDocumentHtmlForPrint(input);
  if (!html.ok) {
    throw new HtmlPdfError("invalid_input", `document could not be rendered for print: ${html.reason}`);
  }
  const started = Date.now();
  const result = await printer.print(html.html);
  return {
    pdf: result.pdf,
    durationMs: result.durationMs,
    wallMs: Date.now() - started,
    htmlBytes: Buffer.byteLength(html.html, "utf8"),
  };
}

export function pdfFailureOf(error: unknown): PdfFailure {
  if (!(error instanceof HtmlPdfError)) {
    return { status: 500, body: { error: "pdf_render_failed" } };
  }
  switch (error.code) {
    case "input_too_large":
      return {
        status: 413,
        body: { error: "too_large", maxBytes: HTML_PDF_LIMITS.maxHtmlBytes, stage: "html" },
      };
    case "output_too_large":
      return {
        status: 413,
        body: { error: "too_large", maxBytes: HTML_PDF_LIMITS.maxPdfBytes, stage: "pdf" },
      };
    case "unavailable":
    case "closed":
    case "invalid_options":
      return { status: 503, body: { error: "pdf_unavailable" } };
    case "busy":
      return { status: 503, body: { error: "pdf_busy" } };
    case "timeout":
      return { status: 504, body: { error: "pdf_timeout" } };
    case "invalid_input":
    case "unsafe_content":
    case "print_failed":
      return { status: 500, body: { error: "pdf_render_failed" } };
  }
}
