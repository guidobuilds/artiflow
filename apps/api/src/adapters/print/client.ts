import net from "node:net";

import {
  encodePrintFrame,
  HTML_PDF_LIMITS,
  HTML_PDF_LIMIT_CEILINGS,
  HtmlPdfError,
  isHtmlPdfErrorCode,
  PRINT_FRAME_ERROR,
  PRINT_FRAME_PDF,
  PRINT_FRAME_REQUEST,
  PRINT_PROTOCOL_HEADER_BYTES,
  PRINT_SOCKET_DEFAULT,
  PRINT_SOCKET_ENV,
  type HtmlPdfPrinter,
  type HtmlPdfPrinterStats,
  type HtmlPdfPrintResult,
} from "./contract.ts";

export { HTML_PDF_LIMITS, HtmlPdfError } from "./contract.ts";
export type { HtmlPdfErrorCode, HtmlPdfPrinter, HtmlPdfPrinterStats, HtmlPdfPrintResult } from "./contract.ts";

export type PrintClientOptions = {
  readonly socketPath?: string;
  readonly timeoutMs?: number;
  readonly maxHtmlBytes?: number;
  readonly maxResponseBytes?: number;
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

const parseErrorBody = (body: Buffer): HtmlPdfError => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    return new HtmlPdfError("unavailable", "print service returned an invalid error response");
  }
  if (typeof parsed === "object" && parsed !== null) {
    const code = Reflect.get(parsed, "code");
    const detail = Reflect.get(parsed, "detail");
    if (isHtmlPdfErrorCode(code) && typeof detail === "string") return new HtmlPdfError(code, detail);
  }
  return new HtmlPdfError("unavailable", "print service returned an invalid error response");
};

const requestPdf = (socketPath: string, html: string, timeoutMs: number, maxResponseBytes: number): Promise<Buffer> =>
  new Promise<Buffer>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let buffer: Buffer = Buffer.alloc(0);
    const socket = net.createConnection(socketPath);
    const finish = (error: HtmlPdfError | null, pdf?: Buffer): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      socket.destroy();
      if (error !== null) reject(error);
      else resolve(pdf ?? Buffer.alloc(0));
    };
    timer = setTimeout(() => finish(new HtmlPdfError("timeout", "print service request timed out")), timeoutMs);
    socket.on("connect", () => {
      socket.write(encodePrintFrame(PRINT_FRAME_REQUEST, Buffer.from(html, "utf8")));
    });
    socket.on("data", (chunk: Buffer) => {
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      if (buffer.length < PRINT_PROTOCOL_HEADER_BYTES) return;
      const type = buffer.readUInt8(0);
      const length = buffer.readUInt32BE(1);
      if (length > maxResponseBytes) {
        finish(
          new HtmlPdfError(
            type === PRINT_FRAME_PDF ? "output_too_large" : "unavailable",
            `print service response is ${length} bytes and exceeds the ${maxResponseBytes} byte limit`,
          ),
        );
        return;
      }
      if (buffer.length < PRINT_PROTOCOL_HEADER_BYTES + length) return;
      const body = buffer.subarray(PRINT_PROTOCOL_HEADER_BYTES, PRINT_PROTOCOL_HEADER_BYTES + length);
      if (type === PRINT_FRAME_PDF) {
        finish(null, Buffer.from(body));
        return;
      }
      if (type === PRINT_FRAME_ERROR) {
        finish(parseErrorBody(body));
        return;
      }
      finish(new HtmlPdfError("unavailable", "print service returned an invalid response frame"));
    });
    socket.on("error", (error: Error) => {
      const code = Reflect.get(error, "code");
      const reason = typeof code === "string" ? code : error.message;
      finish(
        new HtmlPdfError("unavailable", `print service is unavailable at ${socketPath}: ${reason}`, { cause: error }),
      );
    });
    socket.on("end", () => {
      finish(new HtmlPdfError("unavailable", "print service closed the connection without a response"));
    });
    socket.on("close", () => {
      finish(new HtmlPdfError("unavailable", "print service closed the connection without a response"));
    });
  });

export function createPrintClient(options: PrintClientOptions = {}): HtmlPdfPrinter {
  let configuredSocketPath = options.socketPath;
  if (configuredSocketPath !== undefined) {
    configuredSocketPath = configuredSocketPath.trim();
    if (configuredSocketPath.length === 0) {
      throw new HtmlPdfError("invalid_options", "socketPath must be a non-empty string");
    }
  }
  const timeoutMs = integerOption(
    "timeoutMs",
    options.timeoutMs,
    HTML_PDF_LIMITS.timeoutMs + 5_000,
    HTML_PDF_LIMIT_CEILINGS.timeoutMs + 5_000,
  );
  const maxHtmlBytes = integerOption(
    "maxHtmlBytes",
    options.maxHtmlBytes,
    HTML_PDF_LIMITS.maxHtmlBytes,
    HTML_PDF_LIMIT_CEILINGS.maxHtmlBytes,
  );
  const maxResponseBytes = integerOption(
    "maxResponseBytes",
    options.maxResponseBytes,
    HTML_PDF_LIMIT_CEILINGS.maxPdfBytes,
    HTML_PDF_LIMIT_CEILINGS.maxPdfBytes,
  );

  let active = 0;
  let closed = false;
  let closePromise: Promise<void> | null = null;
  const idleWaiters: (() => void)[] = [];

  const resolveSocketPath = (): string =>
    configuredSocketPath ?? (process.env[PRINT_SOCKET_ENV]?.trim() || PRINT_SOCKET_DEFAULT);

  const release = (): void => {
    active -= 1;
    if (active === 0) {
      for (const resolve of idleWaiters.splice(0)) resolve();
    }
  };

  const print = async (html: string): Promise<HtmlPdfPrintResult> => {
    if (closed) throw new HtmlPdfError("closed", "printer is closed");
    if (typeof html !== "string") throw new HtmlPdfError("invalid_input", "html must be a non-empty string");
    const bytes = Buffer.byteLength(html, "utf8");
    if (bytes > maxHtmlBytes) {
      throw new HtmlPdfError("input_too_large", `html is ${bytes} bytes and exceeds the ${maxHtmlBytes} byte limit`);
    }
    const startedAt = Date.now();
    active += 1;
    try {
      const pdf = await requestPdf(resolveSocketPath(), html, timeoutMs, maxResponseBytes);
      return { pdf: new Uint8Array(pdf), durationMs: Date.now() - startedAt };
    } finally {
      release();
    }
  };

  const stats = (): HtmlPdfPrinterStats => ({ active, queued: 0, closed });

  const close = (): Promise<void> => {
    if (closePromise !== null) return closePromise;
    closed = true;
    closePromise = active === 0 ? Promise.resolve() : new Promise<void>((resolve) => idleWaiters.push(resolve));
    return closePromise;
  };

  return { print, stats, close };
}
