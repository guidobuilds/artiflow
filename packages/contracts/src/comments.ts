import { z } from "zod";

export const MAX_COMMENT_BODY = 4000;
export const MAX_COMMENT_QUOTE = 2000;
export const MAX_ELEMENT_TEXT_HINT = 120;
export const MAX_ELEMENT_SELECTOR = 512;
export const MAX_ELEMENT_QUOTE = 500;
export const MAX_ANCHOR_TARGET = 200;

export const COMMENT_ANCHOR_KINDS = [
  "text-range",
  "doc-v2",
  "block",
  "element",
  "page-point",
  "board-point",
  "slide-point",
  "artboard-point",
  "interior-point",
] as const;
export type CommentAnchorKind = (typeof COMMENT_ANCHOR_KINDS)[number];

const ratio = z.number().min(0).max(1);
const viewportWidth = z.number().int().min(1).max(1_000_000);
const at = z.object({ x: ratio, y: ratio });

export const textRangeAnchorSchema = z
  .object({
    kind: z.literal("text-range"),
    startLine: z.number().int().min(1),
    startCol: z.number().int().min(1),
    endLine: z.number().int().min(1),
    endCol: z.number().int().min(1),
    quotedText: z.string().min(1).max(MAX_COMMENT_QUOTE),
  })
  .refine(({ startLine, endLine }) => endLine >= startLine, { message: "endLine < startLine" });
export type TextRangeAnchorWire = z.infer<typeof textRangeAnchorSchema>;

export const blockAnchorSchema = z.object({
  kind: z.literal("block"),
  blockId: z.string().min(1).max(MAX_ANCHOR_TARGET),
  offset: z.number().int().min(0),
  quotedText: z.string().min(1).max(MAX_COMMENT_QUOTE),
});
export type BlockAnchorWire = z.infer<typeof blockAnchorSchema>;
export type ResolvedBlockAnchorWire = BlockAnchorWire & {
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
};

export const elementRangeSchema = z
  .object({
    start: z.number().int().min(0),
    end: z.number().int().min(0),
    quotedText: z.string().min(1).max(MAX_ELEMENT_QUOTE),
  })
  .refine(({ start, end }) => start < end, { message: "element_range_start_after_end" })
  .refine(({ start, end, quotedText }) => end - start === quotedText.length, {
    message: "element_range_length_mismatch",
  })
  .refine(({ quotedText }) => quotedText.trim() !== "", { message: "element_range_quote_blank" });
export type ElementRangeWire = z.infer<typeof elementRangeSchema>;

export const elementAnchorSchema = z
  .object({
    kind: z.literal("element"),
    selector: z.string().max(MAX_ELEMENT_SELECTOR),
    point: at,
    textHint: z.string().max(MAX_ELEMENT_TEXT_HINT),
    viewportWidth,
    range: elementRangeSchema.optional(),
  })
  .refine(({ selector, textHint }) => selector !== "" || textHint !== "", { message: "element_anchor_needs_locator" });
export type ElementAnchorWire = z.infer<typeof elementAnchorSchema>;

export const pagePointAnchorSchema = z.object({
  kind: z.literal("page-point"),
  x: ratio,
  y: z.number().min(0),
  viewportWidth,
});
export type PagePointAnchorWire = z.infer<typeof pagePointAnchorSchema>;

export const boardPointAnchorSchema = z.object({
  kind: z.literal("board-point"),
  boardId: z.string().min(1),
  nodeId: z.string().min(1),
  x: ratio,
  y: ratio,
});
export type BoardPointAnchorWire = z.infer<typeof boardPointAnchorSchema>;

export const slidePointAnchorSchema = z.object({
  kind: z.literal("slide-point"),
  slideId: z.string().min(1),
  nodeId: z.string().min(1),
  x: ratio,
  y: ratio,
});
export type SlidePointAnchorWire = z.infer<typeof slidePointAnchorSchema>;

export const artboardPointAnchorSchema = z
  .object({
    kind: z.literal("artboard-point"),
    boardId: z.string().min(1).max(MAX_ANCHOR_TARGET),
    revisionId: z.string().min(1).max(MAX_ANCHOR_TARGET).optional(),
    htmlDigest: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    selector: z.string().max(MAX_ELEMENT_SELECTOR),
    textHint: z.string().max(MAX_ELEMENT_TEXT_HINT),
    x: ratio,
    y: ratio,
    viewportWidth,
  })
  .refine(({ revisionId, htmlDigest }) => (revisionId === undefined) !== (htmlDigest === undefined), {
    message: "artboard_anchor_needs_identity",
  })
  .refine(({ selector, textHint }) => selector !== "" || textHint !== "", {
    message: "artboard_anchor_needs_locator",
  });
export type ArtboardPointAnchorWire = z.infer<typeof artboardPointAnchorSchema>;

export const INTERIOR_ANCHOR_DIGEST = /^[0-9a-f]{16}$/;

export const interiorPointAnchorSchema = z.object({
  kind: z.literal("interior-point"),
  frameId: z.string().min(1).max(MAX_ANCHOR_TARGET),
  nodeId: z.string().min(1).max(MAX_ANCHOR_TARGET),
  tag: z.string().min(1).max(64),
  digest: z.string().regex(INTERIOR_ANCHOR_DIGEST),
  point: at,
});
export type InteriorPointAnchorWire = z.infer<typeof interiorPointAnchorSchema>;

export const docV2ImageRegionSchema = z.object({
  x: ratio,
  y: ratio,
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1),
});

export const docV2AnchorSchema = z
  .object({
    kind: z.literal("doc-v2"),
    tabId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/),
    nodeId: z.string().regex(/^n_[0-9a-f]{32}$/),
    targetKind: z.enum(["text", "line", "cell", "image", "block"]),
    start: z.number().int().min(0).optional(),
    end: z.number().int().min(0).optional(),
    line: z.number().int().min(1).optional(),
    region: docV2ImageRegionSchema.optional(),
    quotedText: z.string().max(MAX_COMMENT_QUOTE),
  })
  .superRefine((value, ctx) => {
    if (value.targetKind === "text") {
      if (value.start === undefined || value.end === undefined || value.start >= value.end)
        ctx.addIssue({ code: "custom", message: "doc_v2_text_range_required", path: ["start"] });
      if (value.quotedText === "")
        ctx.addIssue({ code: "custom", message: "doc_v2_quote_required", path: ["quotedText"] });
    }
    if (value.targetKind === "line") {
      if (value.line === undefined) ctx.addIssue({ code: "custom", message: "doc_v2_line_required", path: ["line"] });
      if (
        value.start !== undefined &&
        value.end !== undefined &&
        (value.start >= value.end || !Number.isInteger(value.start) || !Number.isInteger(value.end))
      )
        ctx.addIssue({ code: "custom", message: "doc_v2_line_range_required", path: ["start"] });
      if (value.quotedText === "")
        ctx.addIssue({ code: "custom", message: "doc_v2_quote_required", path: ["quotedText"] });
    }
    if (value.region !== undefined) {
      if (value.region.width <= 0 || value.region.height <= 0)
        ctx.addIssue({ code: "custom", message: "doc_v2_region_size_required", path: ["region"] });
      if (value.region.x + value.region.width > 1.000001 || value.region.y + value.region.height > 1.000001)
        ctx.addIssue({ code: "custom", message: "doc_v2_region_outside_image", path: ["region"] });
    }
  });
export type DocV2AnchorWire = z.infer<typeof docV2AnchorSchema>;

export const commentAnchorSchema = z.discriminatedUnion("kind", [
  textRangeAnchorSchema,
  docV2AnchorSchema,
  blockAnchorSchema,
  elementAnchorSchema,
  pagePointAnchorSchema,
  boardPointAnchorSchema,
  slidePointAnchorSchema,
  artboardPointAnchorSchema,
  interiorPointAnchorSchema,
]);
export type CommentAnchorWire = z.infer<typeof commentAnchorSchema>;

export const commentAuthorSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  image: z.string().nullable(),
});
export type CommentAuthorWire = z.infer<typeof commentAuthorSchema>;

export const commentReactionSchema = z.object({
  emoji: z.string().min(1).max(32),
  count: z.number().int().min(1),
  reacted: z.boolean(),
});
export type CommentReactionWire = z.infer<typeof commentReactionSchema>;

export const commentEntrySchema = z.object({
  id: z.string().min(1),
  authorId: z.string(),
  author: commentAuthorSchema,
  anchor: commentAnchorSchema.nullable(),
  body: z.string(),
  resolvedAt: z.string().nullable(),
  createdAt: z.string(),
  canDelete: z.boolean(),
  editedAt: z.string().nullable().optional(),
  assignee: commentAuthorSchema.nullable().optional(),
  mentions: z.array(commentAuthorSchema).optional(),
  reactions: z.array(commentReactionSchema).optional(),
  read: z.boolean().optional(),
});
export type CommentEntryWire = z.infer<typeof commentEntrySchema>;

export const commentThreadSchema = commentEntrySchema.extend({
  replies: z.array(commentEntrySchema),
  orphaned: z.boolean().optional(),
  unread: z.boolean().optional(),
  tabId: z.string().nullable(),
});
export type CommentThreadWire = z.infer<typeof commentThreadSchema>;

export const commentListResponseSchema = z.object({
  canComment: z.boolean(),
  comments: z.array(commentThreadSchema),
});
export type CommentListResponse = z.infer<typeof commentListResponseSchema>;

export const createCommentRequestSchema = z
  .object({
    anchor: commentAnchorSchema.optional(),
    body: z.string(),
    parentId: z.string().optional(),
    tabId: z.string().optional(),
    expectedRevisionId: z.string().trim().min(1).optional(),
    expectedSeq: z.number().int().min(0).optional(),
    mentionIds: z.array(z.string().min(1)).max(50).optional(),
    assigneeId: z.string().min(1).nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.parentId === undefined && value.anchor === undefined)
      ctx.addIssue({ code: "custom", message: "root_requires_anchor", path: ["anchor"] });
    if (value.parentId === undefined && value.expectedRevisionId === undefined && value.anchor?.kind !== "doc-v2")
      ctx.addIssue({ code: "custom", message: "expected_revision_required", path: ["expectedRevisionId"] });
    if (value.parentId !== undefined && value.anchor !== undefined)
      ctx.addIssue({ code: "custom", message: "reply_has_no_anchor", path: ["anchor"] });
    if (value.parentId !== undefined && value.tabId !== undefined)
      ctx.addIssue({ code: "custom", message: "reply_has_no_tab", path: ["tabId"] });
  });
export type CreateCommentRequest = z.infer<typeof createCommentRequestSchema>;

export const commentMutationResponseSchema = z.object({ id: z.string().min(1) });
export type CommentMutationResponse = z.infer<typeof commentMutationResponseSchema>;

export const updateCommentRequestSchema = z.object({ body: z.string().min(1) });
export type UpdateCommentRequest = z.infer<typeof updateCommentRequestSchema>;

export const assignCommentRequestSchema = z.object({ assigneeId: z.string().min(1).nullable() });
export type AssignCommentRequest = z.infer<typeof assignCommentRequestSchema>;

export const commentReactionRequestSchema = z.object({ emoji: z.string().min(1).max(32) });
export type CommentReactionRequest = z.infer<typeof commentReactionRequestSchema>;

export const commentReactionsResponseSchema = z.object({
  id: z.string().min(1),
  reactions: z.array(commentReactionSchema),
});
export type CommentReactionsResponse = z.infer<typeof commentReactionsResponseSchema>;

export const relinkCommentRequestSchema = z.object({ anchor: docV2AnchorSchema });
export type RelinkCommentRequest = z.infer<typeof relinkCommentRequestSchema>;

export const commentParticipantsResponseSchema = z.object({ users: z.array(commentAuthorSchema) });
export type CommentParticipantsResponse = z.infer<typeof commentParticipantsResponseSchema>;
