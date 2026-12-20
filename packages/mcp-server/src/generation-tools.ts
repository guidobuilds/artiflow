import { z } from "zod";

export const generationPlacementSchema = z.object({
  pageId: z.string().min(1).max(200).optional(),
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
});

export const generationReservationTypeSchema = z.enum([
  "paragraph",
  "heading",
  "blockquote",
  "bulletList",
  "orderedList",
  "taskList",
  "codeBlock",
  "mermaidBlock",
  "mathBlock",
  "table",
]);

export const generationOutlineEntrySchema = z.object({
  label: z.string(),
  placement: generationPlacementSchema.optional(),
  type: generationReservationTypeSchema.optional(),
  level: z.number().int().min(1).max(6).optional(),
});

export const generationStartInputSchema = z.object({
  title: z.string().min(1).max(200),
  kind: z.enum(["markdown", "canvas"]).optional(),
  outline: z.array(generationOutlineEntrySchema).max(100).optional(),
  idempotencyKey: z.string().min(1).max(200),
});

export const generationTargetFields = {
  artifactId: z.string().min(1).max(100).optional(),
  tabId: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,31}$/)
    .optional(),
  sessionId: z.string().min(1).max(100).optional(),
};

export const generationGetInputSchema = z.object(generationTargetFields);

export const generationBlockSchema = z.object({
  sessionId: z.string().min(1).max(100),
  nextIntent: z
    .object({
      label: z.string(),
      reservationId: z.string().optional(),
    })
    .nullable()
    .optional(),
  close: z.boolean().optional(),
});

export const generationMutationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("activity"), activity: z.string() }),
  z.object({
    kind: z.literal("intent"),
    intent: z
      .object({
        label: z.string(),
        reservationId: z.string().optional(),
      })
      .nullable(),
  }),
  z.object({
    kind: z.literal("append"),
    reservations: z.array(generationOutlineEntrySchema).max(100),
  }),
  z.object({
    kind: z.literal("withdraw"),
    reservationIds: z.array(z.string()).max(100),
  }),
  z.object({ kind: z.literal("cancel") }),
  z.object({ kind: z.literal("fail") }),
  z.object({ kind: z.literal("complete") }),
  z.object({ kind: z.literal("resume") }),
]);

export const generationUpdateInputSchema = z.object({
  ...generationTargetFields,
  idempotencyKey: z.string().min(1).max(200),
  expectedProgressSeq: z.number().int().min(0).optional(),
  mutation: generationMutationSchema,
});

export const editAnnouncementTargetSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("insert-block"),
      afterBlockId: z.string().min(1).max(100).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("replace-block"),
      blockId: z.string().min(1).max(100),
    })
    .strict(),
  z
    .object({
      kind: z.literal("add-frame"),
      pageId: z.string().min(1).max(200).optional(),
      placement: generationPlacementSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("edit-frame"),
      frameId: z.string().min(1).max(200),
    })
    .strict(),
  z
    .object({
      kind: z.literal("move-frame"),
      frameId: z.string().min(1).max(200),
    })
    .strict(),
]);

export const editAnnounceInputSchema = z.object({
  artifactId: z.string().min(1).max(100),
  tabId: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,31}$/)
    .optional(),
  target: editAnnouncementTargetSchema,
});

export const editAnnounceOutputSchema = z.object({
  announcementId: z.string(),
  artifactId: z.string(),
  tabId: z.string(),
  kind: z.enum(["markdown", "canvas"]),
  target: editAnnouncementTargetSchema,
  createdAt: z.string(),
  expiresAt: z.string(),
});

export type EditAnnouncementTargetInput = z.infer<typeof editAnnouncementTargetSchema>;
export type EditAnnounceInput = z.infer<typeof editAnnounceInputSchema>;
export type EditAnnounceOutput = z.infer<typeof editAnnounceOutputSchema>;

export const documentOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("replace_text"),
    find: z.string().min(1),
    replace: z.string(),
    all: z.boolean().optional(),
    expectedOccurrences: z.number().int().min(1).optional(),
  }),
  z.object({
    op: z.literal("insert_text"),
    text: z.string().min(1),
    at: z.object({ line: z.number().int().min(1), column: z.number().int().min(1) }).optional(),
  }),
  z.object({
    op: z.literal("delete_range"),
    start: z.object({ line: z.number().int().min(1), column: z.number().int().min(1) }),
    end: z.object({ line: z.number().int().min(1), column: z.number().int().min(1) }),
  }),
  z.object({
    op: z.literal("append_blocks"),
    text: z.string().min(1),
    blockId: z.string().min(1).optional(),
  }),
  z.object({ op: z.literal("replace_document"), text: z.string().min(1) }),
  z
    .object({
      op: z.literal("replace_block"),
      blockId: z.string().min(1),
      markdown: z.string().min(1),
      ifHash: z.string().min(1).optional(),
      ifRev: z.number().int().min(0).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("insert_blocks"),
      markdown: z.string().min(1),
      beforeBlockId: z.string().min(1).optional(),
      afterBlockId: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("delete_block"),
      blockId: z.string().min(1),
      ifHash: z.string().min(1).optional(),
      ifRev: z.number().int().min(0).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("move_block"),
      blockId: z.string().min(1),
      beforeBlockId: z.string().min(1).optional(),
      afterBlockId: z.string().min(1).optional(),
      ifHash: z.string().min(1).optional(),
      ifRev: z.number().int().min(0).optional(),
    })
    .strict(),
]);

export const documentApplyRequestSchema = z.object({
  baseSeq: z.number().int().min(0),
  tabId: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,31}$/)
    .optional(),
  idempotencyKey: z.string().min(1).max(100),
  ops: z.array(documentOpSchema).min(1).max(50),
  generation: generationBlockSchema.optional(),
});

export const generationReservationSchema = z.object({
  id: z.string(),
  label: z.string(),
  state: z.enum(["pending", "completed", "withdrawn"]),
  placement: generationPlacementSchema.optional(),
  type: generationReservationTypeSchema.optional(),
  level: z.number().int().min(1).max(6).optional(),
  guard: z.string().optional(),
});

export const generationIntentSchema = z.object({ label: z.string(), reservationId: z.string().optional() }).nullable();

export const generationSnapshotOutputSchema = z.object({
  sessionId: z.string(),
  artifactId: z.string(),
  tabId: z.string(),
  kind: z.enum(["markdown", "canvas"]),
  formatVersion: z.literal(2).optional(),
  title: z.string().nullable(),
  status: z.enum(["active", "completed", "cancelled", "failed"]),
  activity: z.enum(["working", "idle"]),
  currentIntent: generationIntentSchema,
  progressSeq: z.number().int(),
  shareableSeq: z.number().int(),
  reservations: z.array(generationReservationSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastActivityAt: z.string(),
  closedAt: z.string().nullable(),
  draftSeq: z.number().int(),
  publishedSeq: z.number().int(),
});

export const generationBatchOutputSchema = generationSnapshotOutputSchema.extend({
  contentSeq: z.number().int(),
  completedReservationIds: z.array(z.string()),
  remaining: z.array(z.string()),
});

export type GenerationJsonObject = {
  type: "object";
  properties: Record<string, unknown>;
  required: string[];
};

const jsonObjectOf = (schema: z.ZodType): GenerationJsonObject => {
  const generated = z.toJSONSchema(schema, { io: "input" }) as {
    properties?: Record<string, unknown>;
    required?: string[];
  };
  return { type: "object", properties: generated.properties ?? {}, required: generated.required ?? [] };
};

export const generationStartInputFragment = jsonObjectOf(generationStartInputSchema);
export const generationGetInputFragment = jsonObjectOf(generationGetInputSchema);
export const generationUpdateInputFragment = jsonObjectOf(generationUpdateInputSchema);
export const documentApplyRequestFragment = jsonObjectOf(documentApplyRequestSchema);

export type GenerationStartInput = z.infer<typeof generationStartInputSchema>;
export type GenerationGetInput = z.infer<typeof generationGetInputSchema>;
export type GenerationUpdateInput = z.infer<typeof generationUpdateInputSchema>;
export type GenerationMutationInput = z.infer<typeof generationMutationSchema>;
export type GenerationBlockInput = z.infer<typeof generationBlockSchema>;
export type GenerationReservationOutput = z.infer<typeof generationReservationSchema>;
export type GenerationSnapshotOutput = z.infer<typeof generationSnapshotOutputSchema>;
export type GenerationBatchOutput = z.infer<typeof generationBatchOutputSchema>;
export type DocumentApplyRequest = z.infer<typeof documentApplyRequestSchema>;
