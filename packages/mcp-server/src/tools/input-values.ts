import { z } from "zod";

import { BASE64 } from "@artiflow/mcp-server/constants";

export const documentIdSchema = z.string().min(1).max(100);
export const tabIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,31}$/)
  .optional()
  .describe(
    "Optional tab of the document, defaulting to the main tab. Any tab other than main accepts a tab id from document_tabs; an id the document does not hold refuses with unknown_tab.",
  );

export const objectRecord = (value: unknown): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  if (typeof value === "object" && value !== null) for (const [key, entry] of Object.entries(value)) out[key] = entry;
  return out;
};

export function decodeBase64(value: string): Uint8Array | undefined {
  if (!BASE64.test(value)) return undefined;
  const bytes = Buffer.from(value, "base64");
  return bytes.length > 0 ? bytes : undefined;
}
