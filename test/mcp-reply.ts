import { EXTERNAL_CONTENT_RULE } from "../packages/mcp-server/src/constants.ts";

type TextBlock = { type?: string; text?: string };

export const RULE_BLOCK_TEXT = EXTERNAL_CONTENT_RULE;

export const textBlocksOf = (content: unknown): string[] =>
  (Array.isArray(content) ? (content as TextBlock[]) : [])
    .map((block) => (typeof block.text === "string" ? block.text : ""))
    .filter((text) => text !== "");

export const jsonBlockOf = (content: unknown): string =>
  textBlocksOf(content).find((text) => text.startsWith("{")) ?? "{}";

export const jsonPayloadOf = (result: unknown): Record<string, unknown> =>
  JSON.parse(jsonBlockOf((result as { content?: unknown } | null | undefined)?.content)) as Record<string, unknown>;
