import { highlightDocCode, type DocCodeOptions } from "../doc/doc-code.ts";
import { renderDocMath, type DocMathOptions } from "../doc/doc-math.ts";
import { renderDocMermaid, type DocMermaidOptions } from "../doc/doc-mermaid.ts";
import type { DocReadingMathInline, DocReadingRenderOptions, DocReadingSpecializedBlock } from "./doc-render.ts";

export type DocSpecializedErrorKind = "code" | "mermaid" | "math" | "math-inline";

export type DocSpecializedError = {
  readonly kind: DocSpecializedErrorKind;
  readonly reason: string;
  readonly message: string;
  readonly offset?: number;
  readonly line?: number;
  readonly column?: number;
  readonly limit?: number;
};

export type DocSpecializedRenderResult =
  | { readonly ok: true; readonly html: string }
  | { readonly ok: false; readonly error: DocSpecializedError; readonly fallbackHtml: string };

export type DocSpecializedOptions = {
  readonly code?: DocCodeOptions;
  readonly mermaid?: DocMermaidOptions;
  readonly math?: DocMathOptions;
};

const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const errorPosition = (error: { line?: number; column?: number }): string =>
  error.line === undefined
    ? ""
    : error.column === undefined
      ? ` (line ${error.line})`
      : ` (line ${error.line}, column ${error.column})`;

const reasonLabel = (reason: string): string => reason.replaceAll("_", " ");

const sourceFallback = (
  kind: "mermaid" | "math",
  source: string,
  label: string,
  error: DocSpecializedError,
): string => {
  const message = `${label} error (${reasonLabel(error.reason)}): ${error.message}${errorPosition(error)}`;
  return `<div class="doc-specialized-error" role="alert" data-specialized-state="error" data-error-reason="${escapeHtml(error.reason)}"><p class="doc-specialized-error-message">${escapeHtml(message)}</p><pre class="doc-specialized-source"><code class="language-${kind}">${escapeHtml(source)}</code></pre></div>`;
};

const mermaidErrorFallback = (error: DocSpecializedError): string => {
  const position =
    error.line === undefined
      ? ""
      : error.column === undefined
        ? ` on line ${error.line}`
        : ` on line ${error.line}, column ${error.column}`;
  return `<div class="doc-specialized-error" role="alert" data-specialized-state="error" data-error-reason="${escapeHtml(error.reason)}"><p class="doc-specialized-error-message">${escapeHtml(`This diagram has an error${position}.`)}</p></div>`;
};

export function renderDocSpecializedBlock(
  block: DocReadingSpecializedBlock,
  options: DocSpecializedOptions = {},
): DocSpecializedRenderResult {
  if (block.kind === "codeBlock") {
    const highlighted = highlightDocCode(block.text, block.language, options.code ?? {});
    if (!highlighted.ok) {
      const error: DocSpecializedError = {
        kind: "code",
        reason: highlighted.error.reason,
        message: highlighted.error.message,
        ...(highlighted.error.offset === undefined ? {} : { offset: highlighted.error.offset }),
        ...(highlighted.error.limit === undefined ? {} : { limit: highlighted.error.limit }),
      };
      return { ok: false, error, fallbackHtml: escapeHtml(block.text) };
    }
    return { ok: true, html: highlighted.html };
  }
  if (block.kind === "mermaidBlock") {
    const rendered = renderDocMermaid(block.source, options.mermaid ?? {});
    if (!rendered.ok) {
      const error: DocSpecializedError = {
        kind: "mermaid",
        reason: rendered.error.reason,
        message: rendered.error.message,
        offset: rendered.error.offset,
        line: rendered.error.line,
        column: rendered.error.column,
        ...(rendered.error.limit === undefined ? {} : { limit: rendered.error.limit }),
      };
      return { ok: false, error, fallbackHtml: mermaidErrorFallback(error) };
    }
    return {
      ok: true,
      html: `<div class="doc-specialized-rendered doc-mermaid-rendered" data-specialized-state="rendered">${rendered.html}</div>`,
    };
  }
  const rendered = renderDocMath(block.source, { ...options.math, display: "block" });
  if (!rendered.ok) {
    const error: DocSpecializedError = {
      kind: "math",
      reason: rendered.error.reason,
      message: rendered.error.message,
      offset: rendered.error.offset,
      line: rendered.error.line,
      column: rendered.error.column,
      ...(rendered.error.limit === undefined ? {} : { limit: rendered.error.limit }),
    };
    return { ok: false, error, fallbackHtml: sourceFallback("math", block.source, "Math", error) };
  }
  return {
    ok: true,
    html: `<div class="doc-specialized-rendered doc-math-rendered" data-specialized-state="rendered">${rendered.html}</div>`,
  };
}

export function renderDocSpecializedInline(
  inline: DocReadingMathInline,
  options: DocSpecializedOptions = {},
): DocSpecializedRenderResult {
  const rendered = renderDocMath(inline.source, { ...options.math, display: "inline" });
  if (!rendered.ok) {
    const error: DocSpecializedError = {
      kind: "math-inline",
      reason: rendered.error.reason,
      message: rendered.error.message,
      offset: rendered.error.offset,
      line: rendered.error.line,
      column: rendered.error.column,
      ...(rendered.error.limit === undefined ? {} : { limit: rendered.error.limit }),
    };
    const message = `Math error (${reasonLabel(error.reason)}): ${error.message}${errorPosition(error)}`;
    return {
      ok: false,
      error,
      fallbackHtml: `<span class="doc-specialized-error doc-math-error" role="alert" data-specialized-state="error" data-error-reason="${escapeHtml(error.reason)}"><span class="doc-specialized-error-message">${escapeHtml(message)}</span> <code>${escapeHtml(inline.source)}</code></span>`,
    };
  }
  return {
    ok: true,
    html: `<span class="doc-specialized-rendered doc-math-rendered" data-specialized-state="rendered">${rendered.html}</span>`,
  };
}

export function docSpecializedRenderOptions(
  options: DocSpecializedOptions = {},
): Pick<DocReadingRenderOptions, "renderSpecializedBlock" | "renderSpecializedInline"> {
  return {
    renderSpecializedBlock: (block) => {
      const rendered = renderDocSpecializedBlock(block, options);
      return rendered.ok ? rendered.html : rendered.fallbackHtml;
    },
    renderSpecializedInline: (inline) => {
      const rendered = renderDocSpecializedInline(inline, options);
      return rendered.ok ? rendered.html : rendered.fallbackHtml;
    },
  };
}
