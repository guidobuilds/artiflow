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

export const PRINT_SOCKET_ENV = "ARTIFLOW_PRINT_SOCKET";
export const PRINT_SOCKET_DEFAULT = "/run/artiflow-print/print.sock";
export const PRINT_PROTOCOL_HEADER_BYTES = 5;
export const PRINT_FRAME_REQUEST = 1;
export const PRINT_FRAME_PDF = 2;
export const PRINT_FRAME_ERROR = 3;

export type HtmlPdfPrinterOptions = {
  readonly executablePath?: string;
  readonly maxHtmlBytes?: number;
  readonly maxPdfBytes?: number;
  readonly timeoutMs?: number;
  readonly maxConcurrent?: number;
  readonly maxQueue?: number;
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

const ERROR_CODES = new Set<string>([
  "invalid_options",
  "invalid_input",
  "input_too_large",
  "unsafe_content",
  "busy",
  "timeout",
  "output_too_large",
  "unavailable",
  "closed",
  "print_failed",
]);

export const isHtmlPdfErrorCode = (value: unknown): value is HtmlPdfErrorCode =>
  typeof value === "string" && ERROR_CODES.has(value);

export const encodePrintFrame = (type: number, body: Uint8Array): Buffer => {
  const payload = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  const frame = Buffer.allocUnsafe(PRINT_PROTOCOL_HEADER_BYTES + payload.length);
  frame.writeUInt8(type, 0);
  frame.writeUInt32BE(payload.length, 1);
  payload.copy(frame, PRINT_PROTOCOL_HEADER_BYTES);
  return frame;
};
