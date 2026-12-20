import { z } from "zod";

export const publishStateSchema = z.enum(["published", "pending", "failed"]);
export type PublishState = z.infer<typeof publishStateSchema>;

export const documentResponseSchema = z.object({
  artifactId: z.string(),
  title: z.string().nullable(),
  kind: z.literal("markdown"),
  revisionId: z.string().min(1).nullable(),
  revisionNumber: z.number().int().nonnegative(),
  text: z.string(),
  seq: z.number().int().nonnegative().optional(),
  publishedSeq: z.number().int().nonnegative().optional(),
  readOnly: z.boolean().optional(),
});
export type DocumentResponse = z.infer<typeof documentResponseSchema>;

export const documentV2ResponseSchema = z.object({
  artifactId: z.string(),
  title: z.string().nullable(),
  kind: z.string(),
  revisionId: z.string().min(1).nullable(),
  revisionNumber: z.number().int().nonnegative(),
  formatVersion: z.literal(2),
  schemaVersion: z.literal(1),
  doc: z.unknown(),
  seq: z.number().int().nonnegative().optional(),
  publishedSeq: z.number().int().nonnegative().optional(),
  readOnly: z.boolean().optional(),
});
export type DocumentV2Response = z.infer<typeof documentV2ResponseSchema>;

export const documentWireResponseSchema = z.union([documentResponseSchema, documentV2ResponseSchema]);
export type DocumentWireResponse = z.infer<typeof documentWireResponseSchema>;

export const htmlDocumentResponseSchema = z.object({
  revisionId: z.string().min(1),
  revisionNumber: z.number().int().positive(),
  sha256: z.string().min(1),
  nonce: z.string().min(1),
  html: z.string(),
  canComment: z.boolean(),
});
export type HtmlDocumentResponse = z.infer<typeof htmlDocumentResponseSchema>;

export const saveDocumentRequestSchema = z
  .object({
    text: z.string(),
    expectedRevisionId: z.string().min(1).optional(),
    expectedSeq: z.number().int().nonnegative().optional(),
    requestId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{8,64}$/)
      .optional(),
  })
  .refine((body) => body.expectedSeq === undefined || body.expectedRevisionId === undefined, {
    path: ["expectedSeq"],
    message: "a save names the sequence or the revision, never both",
  });
export type SaveDocumentRequest = z.infer<typeof saveDocumentRequestSchema>;

export const restoreRevisionRequestSchema = z.object({ expectedRevisionId: z.string().min(1) });
export type RestoreRevisionRequest = z.infer<typeof restoreRevisionRequestSchema>;

export const savedRevisionSchema = z.object({
  artifactId: z.string().optional(),
  revisionId: z.string().min(1),
  revisionNumber: z.number().int().positive(),
  sizeBytes: z.number().optional(),
  sha256: z.string().optional(),
  restoredFrom: z.string().optional(),
  seq: z.number().int().nonnegative().optional(),
  headSeq: z.number().int().nonnegative().optional(),
  publishedSeq: z.number().int().nonnegative().optional(),
  publish: publishStateSchema.optional(),
  publishFailure: z.string().nullable().optional(),
});
export type SavedRevision = z.infer<typeof savedRevisionSchema>;

export const revisionRowSchema = z.object({
  id: z.string(),
  revisionNumber: z.number().int().positive(),
  sizeBytes: z.number(),
  createdAt: z.string(),
});
export const revisionListResponseSchema = z.object({ revisions: z.array(revisionRowSchema) });
export type RevisionListResponse = z.infer<typeof revisionListResponseSchema>;

export const documentExportFormatSchema = z.enum(["markdown", "text", "html", "docx", "pdf"]);
export type DocumentExportFormat = z.infer<typeof documentExportFormatSchema>;

export const documentExportMime: Record<DocumentExportFormat, string> = {
  markdown: "text/markdown; charset=utf-8",
  text: "text/plain; charset=utf-8",
  html: "text/html; charset=utf-8",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
};

export const documentExportExtension: Record<DocumentExportFormat, string> = {
  markdown: "md",
  text: "txt",
  html: "html",
  docx: "docx",
  pdf: "pdf",
};

export const documentExportResponseSchema = z.object({
  artifactId: z.string().min(1),
  name: z.string().min(1),
  mime: z.string().min(1),
  format: documentExportFormatSchema,
  bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  bytesBase64: z.string().min(1),
  notes: z.array(z.string()),
});
export type DocumentExportResponse = z.infer<typeof documentExportResponseSchema>;
