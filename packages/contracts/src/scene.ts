import { z } from "zod";

import { publishStateSchema } from "./document.ts";

export const sceneEnvelopeSchema = z.looseObject({
  formatVersion: z.literal(2),
  frames: z.array(z.record(z.string(), z.unknown())),
});
export type SceneEnvelope = z.infer<typeof sceneEnvelopeSchema>;

export const sceneDraftResponseSchema = z.object({
  kind: z.literal("canvas"),
  artifactId: z.string(),
  seq: z.number().int().nonnegative(),
  publishedSeq: z.number().int().nonnegative(),
  revisionId: z.string().min(1),
  scene: sceneEnvelopeSchema,
});
export type SceneDraftResponse = z.infer<typeof sceneDraftResponseSchema>;

export const publishedSceneAccessSchema = z.enum(["edit", "comment", "view"]);
export type PublishedSceneAccess = z.infer<typeof publishedSceneAccessSchema>;

export const publishedSceneResponseSchema = z.object({
  kind: z.literal("canvas"),
  artifactId: z.string(),
  revisionId: z.string().min(1),
  revisionNumber: z.number().int().positive(),
  access: publishedSceneAccessSchema,
  scene: sceneEnvelopeSchema,
});
export type PublishedSceneResponse = z.infer<typeof publishedSceneResponseSchema>;

export const saveSceneRequestSchema = z.object({
  scene: z.record(z.string(), z.unknown()),
  expectedSeq: z.number().int().nonnegative().optional(),
  requestId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{8,64}$/)
    .optional(),
});
export type SaveSceneRequest = z.infer<typeof saveSceneRequestSchema>;

export const savedSceneSchema = z.object({
  artifactId: z.string(),
  seq: z.number().int().nonnegative(),
  headSeq: z.number().int().nonnegative().optional(),
  publishedSeq: z.number().int().nonnegative(),
  frozen: z.boolean(),
  applied: z.number().int().nonnegative(),
  revisionId: z.string().min(1),
  publish: publishStateSchema.optional(),
  publishFailure: z.string().nullable().optional(),
});
export type SavedScene = z.infer<typeof savedSceneSchema>;
