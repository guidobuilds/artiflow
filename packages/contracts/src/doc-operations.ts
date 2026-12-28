import { z } from "zod";

import { generationBlockSchema } from "./generation.ts";

export const MAX_DOC_READ_ENTRIES = 50;
export const MAX_DOC_READ_BYTES = 65_536;
export const MAX_DOC_APPLY_OPS = 50;
export const MAX_DOC_MARKDOWN_BYTES = 262_144;

const TAB_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const REQUEST_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

const tabIdSchema = z
  .string()
  .regex(TAB_ID_PATTERN)
  .describe(
    "Optional tab of the document, defaulting to main; an id the document does not hold refuses with unknown_tab.",
  );
const nodeIdListSchema = z.array(z.string().min(1).max(100)).min(1).max(MAX_DOC_READ_ENTRIES);

export const docReadInput = z.object({
  artifactId: z.string().min(1).max(100),
  tabId: tabIdSchema.optional(),
  mode: z.enum(["outline", "nodes", "markdown"]).optional(),
  section: z.string().min(1).max(200).optional(),
  nodeIds: nodeIdListSchema.optional(),
  range: z
    .object({ start: z.number().int().min(0), end: z.number().int().min(1) })
    .optional()
    .describe(
      "Exclusive end: structural node ordinals in nodes mode, top-level block indices in outline and markdown modes.",
    ),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(MAX_DOC_READ_ENTRIES).optional(),
  includeGuards: z.boolean().optional(),
  includeAttrs: z.boolean().optional(),
});
export type DocReadToolInput = z.infer<typeof docReadInput>;

export const docApplyInput = z.object({
  artifactId: z.string().min(1).max(100),
  tabId: tabIdSchema.optional(),
  baseSeq: z.number().int().min(0),
  idempotencyKey: z.string().min(1).max(100).regex(REQUEST_KEY_PATTERN),
  ops: z
    .array(z.record(z.string(), z.unknown()))
    .min(1)
    .max(MAX_DOC_APPLY_OPS)
    .describe(
      "Granular operations: doc B2 operations, insert_markdown and replace_markdown; set_attrs is partial and preserves omitted attributes.",
    ),
  generation: generationBlockSchema
    .optional()
    .describe(
      "Progressive Docs generation delivery: { sessionId, nextIntent?, close? } on an artifact with an active generation session.",
    ),
});
export type DocApplyToolInput = z.infer<typeof docApplyInput>;
export const docHistoryInput = z.object({
  artifactId: z.string().min(1).max(100),
  kind: z.enum(["named", "automatic", "protection"]).optional(),
  tabId: tabIdSchema.optional(),
  surface: z.enum(["web", "mcp", "plugin", "api"]).optional(),
  authorKind: z.enum(["person", "agent"]).optional(),
  authorId: z.string().min(1).max(200).optional(),
  from: z.string().min(1).max(40).optional(),
  to: z.string().min(1).max(40).optional(),
  search: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  versionId: z.string().min(1).max(128).optional(),
});
export type DocHistoryToolInput = z.infer<typeof docHistoryInput>;

export const docVersionCreateInput = z.object({
  artifactId: z.string().min(1).max(100),
  name: z.string().min(1).max(120),
});
export type DocVersionCreateToolInput = z.infer<typeof docVersionCreateInput>;

export const docRestoreInput = z.object({
  artifactId: z.string().min(1).max(100),
  versionId: z.string().min(1).max(128),
  scope: z.enum(["document", "tab", "section", "block", "cell"]),
  tabId: tabIdSchema.optional(),
  nodeId: z.string().min(1).max(120).optional(),
  expectedSeq: z.number().int().min(0).optional(),
  idempotencyKey: z.string().min(1).max(100).regex(REQUEST_KEY_PATTERN).optional(),
});
export type DocRestoreToolInput = z.infer<typeof docRestoreInput>;

export const docSuggestInput = z.object({
  artifactId: z.string().min(1).max(100),
  tabId: tabIdSchema.optional(),
  baseSeq: z.number().int().min(0).optional(),
  ops: z
    .array(z.record(z.string(), z.unknown()))
    .min(1)
    .max(MAX_DOC_APPLY_OPS)
    .describe("Doc B2 operations, each stored with subtree guards against the current draft."),
  intervention: z.string().min(1).max(200).optional(),
});
export type DocSuggestToolInput = z.infer<typeof docSuggestInput>;

export const docSuggestionsInput = z.object({
  artifactId: z.string().min(1).max(100),
  tabId: tabIdSchema.optional(),
  status: z.enum(["open", "accepted", "rejected", "withdrawn"]).optional(),
  groupBy: z.enum(["block", "section", "category", "author", "intervention"]).optional(),
});
export type DocSuggestionsToolInput = z.infer<typeof docSuggestionsInput>;

export const docDecideInput = z.object({
  artifactId: z.string().min(1).max(100),
  tabId: tabIdSchema.optional(),
  suggestionId: z.string().min(1).max(100).optional(),
  groupBy: z.enum(["block", "section", "category", "author", "intervention"]).optional(),
  groupKey: z.string().min(1).max(400).optional(),
  verdict: z.enum(["accept", "reject", "withdraw"]),
  idempotencyKey: z.string().min(1).max(160).regex(REQUEST_KEY_PATTERN).optional(),
  expectedSeq: z.number().int().min(0).optional(),
  asOf: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
export type DocDecideToolInput = z.infer<typeof docDecideInput>;
