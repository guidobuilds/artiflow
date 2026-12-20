import { highlightDocV2Code, type DocV2CodeOptions } from "./doc-v2-code.ts";
import { renderDocV2Math, type DocV2MathOptions } from "./doc-v2-math.ts";
import { renderDocV2Mermaid, type DocV2MermaidOptions } from "./doc-v2-mermaid.ts";
import type {
  DocV2ReadingMathInline,
  DocV2ReadingRenderOptions,
  DocV2ReadingSpecializedBlock,
} from "./doc-v2-render.ts";

export type DocV2SpecializedErrorKind = "code" | "mermaid" | "math" | "math-inline";

export type DocV2SpecializedError = {
  readonly kind: DocV2SpecializedErrorKind;
  readonly reason: string;
  readonly message: string;
  readonly offset?: number;
  readonly line?: number;
  readonly column?: number;
  readonly limit?: number;
};

export type DocV2SpecializedRenderResult =
  | { readonly ok: true; readonly html: string }
  | { readonly ok: false; readonly error: DocV2SpecializedError; readonly fallbackHtml: string };

export type DocV2SpecializedOptions = {
  readonly code?: DocV2CodeOptions;
  readonly mermaid?: DocV2MermaidOptions;
  readonly math?: DocV2MathOptions;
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
  error: DocV2SpecializedError,
): string => {
  const message = `${label} error (${reasonLabel(error.reason)}): ${error.message}${errorPosition(error)}`;
  return `<div class="doc-specialized-error" role="alert" data-specialized-state="error" data-error-reason="${escapeHtml(error.reason)}"><p class="doc-specialized-error-message">${escapeHtml(message)}</p><pre class="doc-specialized-source"><code class="language-${kind}">${escapeHtml(source)}</code></pre></div>`;
};

export function renderDocV2SpecializedBlock(
  block: DocV2ReadingSpecializedBlock,
  options: DocV2SpecializedOptions = {},
): DocV2SpecializedRenderResult {
  if (block.kind === "codeBlock") {
    const highlighted = highlightDocV2Code(block.text, block.language, options.code ?? {});
    if (!highlighted.ok) {
      const error: DocV2SpecializedError = {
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
    const rendered = renderDocV2Mermaid(block.source, options.mermaid ?? {});
    if (!rendered.ok) {
      const error: DocV2SpecializedError = {
        kind: "mermaid",
        reason: rendered.error.reason,
        message: rendered.error.message,
        offset: rendered.error.offset,
        line: rendered.error.line,
        column: rendered.error.column,
        ...(rendered.error.limit === undefined ? {} : { limit: rendered.error.limit }),
      };
      return { ok: false, error, fallbackHtml: sourceFallback("mermaid", block.source, "Mermaid diagram", error) };
    }
    return {
      ok: true,
      html: `<div class="doc-specialized-rendered doc-mermaid-rendered" data-specialized-state="rendered">${rendered.html}</div>`,
    };
  }
  const rendered = renderDocV2Math(block.source, { ...options.math, display: "block" });
  if (!rendered.ok) {
    const error: DocV2SpecializedError = {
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

export function renderDocV2SpecializedInline(
  inline: DocV2ReadingMathInline,
  options: DocV2SpecializedOptions = {},
): DocV2SpecializedRenderResult {
  const rendered = renderDocV2Math(inline.source, { ...options.math, display: "inline" });
  if (!rendered.ok) {
    const error: DocV2SpecializedError = {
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

export function docV2SpecializedRenderOptions(
  options: DocV2SpecializedOptions = {},
): Pick<DocV2ReadingRenderOptions, "renderSpecializedBlock" | "renderSpecializedInline"> {
  return {
    renderSpecializedBlock: (block) => {
      const rendered = renderDocV2SpecializedBlock(block, options);
      return rendered.ok ? rendered.html : rendered.fallbackHtml;
    },
    renderSpecializedInline: (inline) => {
      const rendered = renderDocV2SpecializedInline(inline, options);
      return rendered.ok ? rendered.html : rendered.fallbackHtml;
    },
  };
}
