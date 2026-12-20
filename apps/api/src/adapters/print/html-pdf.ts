import { chromium, type Browser, type BrowserContext } from "playwright-core";

import { chromiumLaunchOptions, resolveChromiumTarget, type ChromiumTarget } from "./chromium.ts";

export type HtmlPdfErrorCode =
  | "invalid_options"
  | "invalid_input"
  | "input_too_large"
  | "unsafe_content"
  | "busy"
  | "timeout"
  | "output_too_large"
  | "unavailable"
  | "closed"
  | "print_failed";

export class HtmlPdfError extends Error {
  override name = "HtmlPdfError";
  readonly code: HtmlPdfErrorCode;
  readonly detail: string;

  constructor(code: HtmlPdfErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.code = code;
    this.detail = message;
  }
}

export const HTML_PDF_LIMITS = {
  maxHtmlBytes: 4 * 1024 * 1024,
  maxPdfBytes: 32 * 1024 * 1024,
  timeoutMs: 15_000,
  maxConcurrent: 1,
  maxQueue: 4,
} as const;

export const HTML_PDF_LIMIT_CEILINGS = {
  maxHtmlBytes: 16 * 1024 * 1024,
  maxPdfBytes: 64 * 1024 * 1024,
  timeoutMs: 120_000,
  maxConcurrent: 4,
  maxQueue: 16,
} as const;

export type HtmlPdfPrinterOptions = {
  readonly executablePath?: string;
  readonly maxHtmlBytes?: number;
  readonly maxPdfBytes?: number;
  readonly timeoutMs?: number;
  readonly maxConcurrent?: number;
  readonly maxQueue?: number;
  readonly chromiumSandbox?: boolean;
};

export type HtmlPdfPrintResult = {
  readonly pdf: Uint8Array;
  readonly durationMs: number;
};

export type HtmlPdfPrinterStats = {
  readonly active: number;
  readonly queued: number;
  readonly closed: boolean;
};

export interface HtmlPdfPrinter {
  print(html: string): Promise<HtmlPdfPrintResult>;
  stats(): HtmlPdfPrinterStats;
  close(): Promise<void>;
}

const BASE_PRINT_CSS = `
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body {
  margin: 0;
  background: #fff;
  color: #111;
  font-family: "Helvetica Neue", Helvetica, Arial, "Noto Sans", "Noto Sans CJK", "DejaVu Sans", sans-serif;
  font-size: 11pt;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
h1, h2, h3, h4, h5, h6 { line-height: 1.25; break-after: avoid-page; page-break-after: avoid; }
p { orphans: 3; widows: 3; }
table { border-collapse: collapse; width: 100%; }
thead { display: table-header-group; }
tfoot { display: table-footer-group; }
tr, img, svg, pre, blockquote { break-inside: avoid; page-break-inside: avoid; }
td, th { border: 1px solid #b8b8b8; padding: 4px 6px; vertical-align: top; }
pre, code { font-family: "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; }
a { color: #174f86; text-decoration: underline; }
`.trim();

const PRINT_STYLE = `<style data-artiflow-print>${BASE_PRINT_CSS}</style>`;

const FORBIDDEN_TAGS = new Set([
  "script",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "base",
  "link",
  "form",
  "portal",
]);

const FORBIDDEN_ATTRS = new Set(["srcdoc", "ping"]);
const RESOURCE_ATTRS = new Set(["src", "poster", "background", "data", "action", "formaction"]);

const TAG_PATTERN = /<([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
const ATTR_PATTERN = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;

const safeLinkTarget = (value: string): boolean => {
  const trimmed = value.trim();
  if (trimmed.startsWith("#")) return true;
  const lower = trimmed.toLowerCase();
  return (
    lower.startsWith("https://") ||
    lower.startsWith("http://") ||
    lower.startsWith("mailto:") ||
    lower.startsWith("tel:")
  );
};

const safeResourceValue = (value: string): boolean => {
  const trimmed = value.trim();
  return trimmed.length === 0 || /^data:/i.test(trimmed);
};

const cssProblem = (css: string): string | null => {
  if (/@import\b/i.test(css)) return "css @import is not allowed";
  if (/\bexpression\s*\(/i.test(css)) return "css expression is not allowed";
  if (/\bbehavior\s*:/i.test(css)) return "css behavior is not allowed";
  for (const match of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/gi)) {
    const value = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (value.length > 0 && !/^(?:data:|#)/i.test(value)) return "external css url is not allowed";
  }
  return null;
};

const unsafeContentReason = (html: string): string | null => {
  for (const match of html.matchAll(TAG_PATTERN)) {
    const tag = (match[1] ?? "").toLowerCase();
    const attrs = match[2] ?? "";
    if (FORBIDDEN_TAGS.has(tag)) return `element <${tag}> is not allowed`;
    if (tag === "meta" && /\bhttp-equiv\b/i.test(attrs)) return "meta refresh is not allowed";
    if (/\son[a-z]+\s*=/i.test(attrs)) return "event handler attributes are not allowed";
    for (const attrMatch of attrs.matchAll(ATTR_PATTERN)) {
      const name = (attrMatch[1] ?? "").toLowerCase();
      const value = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "";
      if (FORBIDDEN_ATTRS.has(name)) return `attribute ${name} is not allowed`;
      if (name === "srcset") return "attribute srcset is not allowed";
      if (name === "href" || name === "xlink:href") {
        if (tag === "a" || tag === "area") {
          if (!safeLinkTarget(value)) return "link target is not allowed";
        } else if (!/^(?:#|data:)/i.test(value.trim())) {
          return "resource href is not allowed";
        }
      }
      if (RESOURCE_ATTRS.has(name) && !safeResourceValue(value)) {
        return `external resource ${name} is not allowed`;
      }
      if (name === "style") {
        const problem = cssProblem(value);
        if (problem !== null) return problem;
      }
    }
  }
  for (const match of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) {
    const problem = cssProblem(match[1] ?? "");
    if (problem !== null) return problem;
  }
  if (/<\s*script\b/i.test(html)) return "script is not allowed";
  return null;
};

const injectPrintDocument = (html: string): string => {
  const head = `<meta charset="utf-8">${PRINT_STYLE}`;
  if (/<head\b[^>]*>/i.test(html)) return html.replace(/<head\b[^>]*>/i, (match) => `${match}${head}`);
  if (/<html\b[^>]*>/i.test(html)) return html.replace(/<html\b[^>]*>/i, (match) => `${match}<head>${head}</head>`);
  return `<!doctype html><html><head>${head}</head><body>${html}</body></html>`;
};

const validateHtmlInput = (html: string, maxHtmlBytes: number): void => {
  if (typeof html !== "string" || html.trim().length === 0) {
    throw new HtmlPdfError("invalid_input", "html must be a non-empty string");
  }
  const bytes = Buffer.byteLength(html, "utf8");
  if (bytes > maxHtmlBytes) {
    throw new HtmlPdfError("input_too_large", `html is ${bytes} bytes and exceeds the ${maxHtmlBytes} byte limit`);
  }
  const unsafe = unsafeContentReason(html);
  if (unsafe !== null) throw new HtmlPdfError("unsafe_content", unsafe);
};

const integerOption = (
  name: string,
  value: number | undefined,
  fallback: number,
  maximum: number,
  minimum = 1,
): number => {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new HtmlPdfError("invalid_options", `${name} must be an integer between ${minimum} and ${maximum}`);
  }
  return value;
};

const withTimeout = async <T>(promise: Promise<T>, timeoutMs: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new HtmlPdfError("timeout", "html pdf print timed out")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

const isCallable = (value: unknown): value is (...args: unknown[]) => unknown => typeof value === "function";

const browserKill = (browser: Browser): (() => Promise<void>) | null => {
  const connection: unknown = Reflect.get(browser, "_connection");
  if (typeof connection !== "object" || connection === null) return null;
  const toImpl: unknown = Reflect.get(connection, "toImpl");
  if (!isCallable(toImpl)) return null;
  const implementation: unknown = toImpl.call(connection, browser);
  if (typeof implementation !== "object" || implementation === null) return null;
  const options: unknown = Reflect.get(implementation, "options");
  if (typeof options !== "object" || options === null) return null;
  const browserProcess: unknown = Reflect.get(options, "browserProcess");
  if (typeof browserProcess !== "object" || browserProcess === null) return null;
  const kill: unknown = Reflect.get(browserProcess, "kill");
  if (!isCallable(kill)) return null;
  return async () => {
    await kill.call(browserProcess);
  };
};

const forceKillBrowser = async (browser: Browser): Promise<void> => {
  const kill = browserKill(browser);
  if (kill === null) return;
  await kill().catch(() => undefined);
};

const closeBrowser = async (browser: Browser): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const closed = browser.close().catch(() => undefined);
  try {
    await Promise.race([
      closed,
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve();
        }, 2_000);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  if (!timedOut) return;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      forceKillBrowser(browser),
      new Promise<void>((resolve) => {
        killTimer = setTimeout(resolve, 500);
      }),
    ]);
  } finally {
    if (killTimer !== undefined) clearTimeout(killTimer);
  }
};

const renderPdf = async (
  target: ChromiumTarget,
  documentHtml: string,
  timeoutMs: number,
  chromiumSandbox: boolean,
): Promise<Buffer> => {
  let browser: Browser | null = null;
  let cancelled = false;
  const work = (async (): Promise<Buffer> => {
    let launched: Browser | null = null;
    let context: BrowserContext | null = null;
    try {
      launched = await chromium.launch(chromiumLaunchOptions(target, timeoutMs, chromiumSandbox));
      browser = launched;
      if (cancelled) throw new HtmlPdfError("timeout", "html pdf print timed out");
      context = await launched.newContext({
        javaScriptEnabled: false,
        offline: true,
        serviceWorkers: "block",
        acceptDownloads: false,
        bypassCSP: false,
        ignoreHTTPSErrors: false,
        locale: "en-US",
        timezoneId: "UTC",
      });
      await context.route("**/*", async (route) => {
        const url = route.request().url();
        if (url === "about:blank" || url.startsWith("data:")) {
          await route.continue();
          return;
        }
        await route.abort("blockedbyclient");
      });
      const page = await context.newPage();
      await page.setContent(documentHtml, { waitUntil: "load", timeout: timeoutMs });
      const pdf = await page.pdf({
        format: "A4",
        printBackground: true,
        displayHeaderFooter: false,
        preferCSSPageSize: false,
        scale: 1,
        margin: { top: "16mm", bottom: "16mm", left: "16mm", right: "16mm" },
      });
      return Buffer.from(pdf);
    } finally {
      if (context !== null) await context.close().catch(() => undefined);
      if (launched !== null) await closeBrowser(launched);
      if (browser === launched) browser = null;
    }
  })();
  work.catch(() => undefined);
  try {
    return await withTimeout(work, timeoutMs);
  } catch (error) {
    cancelled = true;
    if (error instanceof HtmlPdfError) throw error;
    if (error instanceof Error) {
      const message = error.message.toLowerCase();
      if (message.includes("timeout") || message.includes("timed out")) {
        throw new HtmlPdfError("timeout", "html pdf print timed out", { cause: error });
      }
    }
    throw new HtmlPdfError("print_failed", "chromium could not print the document", { cause: error });
  } finally {
    cancelled = true;
    const launched = browser;
    if (launched !== null) await closeBrowser(launched);
  }
};

type Waiter = {
  readonly grant: () => void;
  readonly reject: (error: HtmlPdfError) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
};

export function createHtmlPdfPrinter(options: HtmlPdfPrinterOptions = {}): HtmlPdfPrinter {
  const maxHtmlBytes = integerOption(
    "maxHtmlBytes",
    options.maxHtmlBytes,
    HTML_PDF_LIMITS.maxHtmlBytes,
    HTML_PDF_LIMIT_CEILINGS.maxHtmlBytes,
  );
  const maxPdfBytes = integerOption(
    "maxPdfBytes",
    options.maxPdfBytes,
    HTML_PDF_LIMITS.maxPdfBytes,
    HTML_PDF_LIMIT_CEILINGS.maxPdfBytes,
  );
  const timeoutMs = integerOption(
    "timeoutMs",
    options.timeoutMs,
    HTML_PDF_LIMITS.timeoutMs,
    HTML_PDF_LIMIT_CEILINGS.timeoutMs,
  );
  const maxConcurrent = integerOption(
    "maxConcurrent",
    options.maxConcurrent,
    HTML_PDF_LIMITS.maxConcurrent,
    HTML_PDF_LIMIT_CEILINGS.maxConcurrent,
  );
  const maxQueue = integerOption(
    "maxQueue",
    options.maxQueue,
    HTML_PDF_LIMITS.maxQueue,
    HTML_PDF_LIMIT_CEILINGS.maxQueue,
    0,
  );
  const chromiumSandbox = options.chromiumSandbox ?? process.env.ARTIFLOW_PDF_CHROMIUM_SANDBOX !== "0";

  let active = 0;
  let closed = false;
  let closePromise: Promise<void> | null = null;
  const waiters: Waiter[] = [];
  const idleWaiters: (() => void)[] = [];

  const timeoutError = (): HtmlPdfError => new HtmlPdfError("timeout", "html pdf print timed out");

  const makeRelease = (): (() => void) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active -= 1;
      const next = closed ? undefined : waiters.shift();
      if (next !== undefined) {
        next.grant();
        return;
      }
      if (active === 0) {
        for (const resolve of idleWaiters.splice(0)) resolve();
      }
    };
  };

  const acquire = (deadline: number): Promise<() => void> => {
    if (closed) return Promise.reject(new HtmlPdfError("closed", "printer is closed"));
    if (active < maxConcurrent) {
      active += 1;
      return Promise.resolve(makeRelease());
    }
    if (waiters.length >= maxQueue)
      return Promise.reject(new HtmlPdfError("busy", "printer concurrency limit reached"));
    const remaining = deadline - Date.now();
    if (remaining <= 0) return Promise.reject(timeoutError());
    return new Promise<() => void>((resolve, reject) => {
      const waiter: Waiter = {
        grant: () => {
          if (waiter.timer !== undefined) clearTimeout(waiter.timer);
          active += 1;
          resolve(makeRelease());
        },
        reject: (error) => {
          if (waiter.timer !== undefined) clearTimeout(waiter.timer);
          reject(error);
        },
        timer: undefined,
      };
      waiter.timer = setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index !== -1) waiters.splice(index, 1);
        waiter.reject(timeoutError());
      }, remaining);
      waiters.push(waiter);
    });
  };

  const print = async (html: string): Promise<HtmlPdfPrintResult> => {
    if (closed) throw new HtmlPdfError("closed", "printer is closed");
    validateHtmlInput(html, maxHtmlBytes);
    const resolution = resolveChromiumTarget(options.executablePath);
    if (!resolution.ok) throw new HtmlPdfError("unavailable", resolution.reason);
    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;
    const release = await acquire(deadline);
    try {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw timeoutError();
      const documentHtml = injectPrintDocument(html);
      const pdf = await renderPdf(resolution.target, documentHtml, remaining, chromiumSandbox);
      if (pdf.length > maxPdfBytes) {
        throw new HtmlPdfError(
          "output_too_large",
          `rendered pdf is ${pdf.length} bytes and exceeds the ${maxPdfBytes} byte limit`,
        );
      }
      return { pdf: new Uint8Array(pdf), durationMs: Date.now() - startedAt };
    } finally {
      release();
    }
  };

  const stats = (): HtmlPdfPrinterStats => ({ active, queued: waiters.length, closed });

  const close = (): Promise<void> => {
    if (closePromise !== null) return closePromise;
    closed = true;
    for (const waiter of waiters.splice(0)) waiter.reject(new HtmlPdfError("closed", "printer is closed"));
    closePromise = active === 0 ? Promise.resolve() : new Promise<void>((resolve) => idleWaiters.push(resolve));
    return closePromise;
  };

  return { print, stats, close };
}
