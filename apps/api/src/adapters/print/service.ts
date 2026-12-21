import { chmodSync, mkdirSync, rmSync } from "node:fs";
import net from "node:net";
import { dirname } from "node:path";

import {
  encodePrintFrame,
  HTML_PDF_LIMITS,
  HTML_PDF_LIMIT_CEILINGS,
  HtmlPdfError,
  PRINT_FRAME_ERROR,
  PRINT_FRAME_PDF,
  PRINT_FRAME_REQUEST,
  PRINT_PROTOCOL_HEADER_BYTES,
  PRINT_SOCKET_DEFAULT,
  PRINT_SOCKET_ENV,
  type HtmlPdfErrorCode,
} from "./contract.ts";
import { createHtmlPdfPrinter } from "./html-pdf.ts";

const integerFromEnvironment = (name: string, fallback: number, maximum: number, minimum = 1): number => {
  const raw = process.env[name]?.trim();
  if (raw === undefined || raw.length === 0) return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new HtmlPdfError("invalid_options", `${name} must be an integer between ${minimum} and ${maximum}`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new HtmlPdfError("invalid_options", `${name} must be an integer between ${minimum} and ${maximum}`);
  }
  return value;
};

type PrintRequest = { readonly ok: true; readonly body: Buffer } | { readonly ok: false; readonly error: HtmlPdfError };

const readPrintRequest = (socket: net.Socket, maxRequestBytes: number): Promise<PrintRequest> =>
  new Promise<PrintRequest>((resolve) => {
    let settled = false;
    let buffer: Buffer = Buffer.alloc(0);
    const finish = (result: PrintRequest): void => {
      if (settled) return;
      settled = true;
      socket.off("data", onData);
      socket.off("end", onEnd);
      socket.off("error", onError);
      socket.off("close", onEnd);
      resolve(result);
    };
    const onData = (chunk: Buffer): void => {
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      if (buffer.length < PRINT_PROTOCOL_HEADER_BYTES) return;
      const type = buffer.readUInt8(0);
      const length = buffer.readUInt32BE(1);
      if (type !== PRINT_FRAME_REQUEST) {
        finish({ ok: false, error: new HtmlPdfError("invalid_input", "unsupported print request frame") });
        return;
      }
      if (length > maxRequestBytes) {
        finish({
          ok: false,
          error: new HtmlPdfError(
            "input_too_large",
            `print request is ${length} bytes and exceeds the ${maxRequestBytes} byte limit`,
          ),
        });
        return;
      }
      if (buffer.length < PRINT_PROTOCOL_HEADER_BYTES + length) return;
      finish({
        ok: true,
        body: Buffer.from(buffer.subarray(PRINT_PROTOCOL_HEADER_BYTES, PRINT_PROTOCOL_HEADER_BYTES + length)),
      });
    };
    const onEnd = (): void => {
      finish({ ok: false, error: new HtmlPdfError("invalid_input", "incomplete print request") });
    };
    const onError = (error: Error): void => {
      finish({ ok: false, error: new HtmlPdfError("print_failed", "print request failed", { cause: error }) });
    };
    socket.on("data", onData);
    socket.on("end", onEnd);
    socket.on("error", onError);
    socket.on("close", onEnd);
  });

const sendError = (socket: net.Socket, error: HtmlPdfError): void => {
  if (socket.destroyed) return;
  const body = Buffer.from(JSON.stringify({ code: error.code, detail: error.detail }), "utf8");
  socket.end(encodePrintFrame(PRINT_FRAME_ERROR, body));
};

const sendPdf = (socket: net.Socket, pdf: Uint8Array): void => {
  if (socket.destroyed) return;
  socket.end(encodePrintFrame(PRINT_FRAME_PDF, pdf));
};

const errorDetails = (error: unknown): { code: HtmlPdfErrorCode; detail: string } => {
  if (error instanceof HtmlPdfError) return { code: error.code, detail: error.detail };
  if (error instanceof Error) return { code: "print_failed", detail: error.message };
  return { code: "print_failed", detail: "print service failed" };
};

const main = async (): Promise<void> => {
  const limits = {
    maxHtmlBytes: integerFromEnvironment(
      "ARTIFLOW_PDF_MAX_HTML_BYTES",
      HTML_PDF_LIMITS.maxHtmlBytes,
      HTML_PDF_LIMIT_CEILINGS.maxHtmlBytes,
    ),
    maxPdfBytes: integerFromEnvironment(
      "ARTIFLOW_PDF_MAX_PDF_BYTES",
      HTML_PDF_LIMITS.maxPdfBytes,
      HTML_PDF_LIMIT_CEILINGS.maxPdfBytes,
    ),
    timeoutMs: integerFromEnvironment(
      "ARTIFLOW_PDF_TIMEOUT_MS",
      HTML_PDF_LIMITS.timeoutMs,
      HTML_PDF_LIMIT_CEILINGS.timeoutMs,
    ),
    maxConcurrent: integerFromEnvironment(
      "ARTIFLOW_PDF_MAX_CONCURRENT",
      HTML_PDF_LIMITS.maxConcurrent,
      HTML_PDF_LIMIT_CEILINGS.maxConcurrent,
    ),
    maxQueue: integerFromEnvironment(
      "ARTIFLOW_PDF_MAX_QUEUE",
      HTML_PDF_LIMITS.maxQueue,
      HTML_PDF_LIMIT_CEILINGS.maxQueue,
      0,
    ),
  };
  const socketPath = process.env[PRINT_SOCKET_ENV]?.trim() || PRINT_SOCKET_DEFAULT;

  const preflight = createHtmlPdfPrinter({ timeoutMs: 30_000 });
  try {
    await preflight.print("<p>artiflow print service ready</p>");
  } catch (error) {
    await preflight.close();
    const details = errorDetails(error);
    console.error(
      `print service: refusing to start without a working Chromium sandbox (${details.code}: ${details.detail})`,
    );
    process.exit(1);
  } finally {
    await preflight.close();
  }

  const printer = createHtmlPdfPrinter(limits);
  process.umask(0o077);
  mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
  chmodSync(dirname(socketPath), 0o700);
  rmSync(socketPath, { force: true });

  const server = net.createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.setTimeout(limits.timeoutMs + 5_000, () => socket.destroy());
    const deadline = setTimeout(() => socket.destroy(), limits.timeoutMs + 5_000);
    socket.on("close", () => clearTimeout(deadline));
    void (async () => {
      const request = await readPrintRequest(socket, limits.maxHtmlBytes);
      if (!request.ok) {
        sendError(socket, request.error);
        return;
      }
      try {
        const result = await printer.print(request.body.toString("utf8"));
        sendPdf(socket, result.pdf);
      } catch (error) {
        const details = errorDetails(error);
        sendError(socket, new HtmlPdfError(details.code, details.detail));
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => resolve());
  });
  chmodSync(socketPath, 0o600);
  console.log(`print service: ready on ${socketPath}`);

  let stopping = false;
  const shutdown = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    server.close();
    await printer.close();
    rmSync(socketPath, { force: true });
    process.exit(0);
  };
  process.on("SIGTERM", () => {
    void shutdown();
  });
  process.on("SIGINT", () => {
    void shutdown();
  });
};

main().catch((error: unknown) => {
  const details = errorDetails(error);
  console.error(`print service: failed to start (${details.code}: ${details.detail})`);
  process.exit(1);
});
