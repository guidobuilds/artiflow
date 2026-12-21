import { z } from "zod";

import { commentThreadSchema } from "./comments.ts";

export const SHARE_ROLES = ["reader", "editor", "commenter"] as const;
export type ShareRole = (typeof SHARE_ROLES)[number];
export const DEFAULT_SHARE_ROLE: ShareRole = "reader";
export const shareRoleSchema = z.enum(SHARE_ROLES);

export const isShareRole = (value: unknown): value is ShareRole =>
  typeof value === "string" && (SHARE_ROLES as readonly string[]).includes(value);

export const shareGrantSchema = z.object({
  id: z.string().min(1),
  sharedWithUserId: z.string().optional(),
  sharedWith: z.object({ email: z.string() }),
  createdAt: z.string(),
  role: shareRoleSchema,
});
export type ShareGrant = z.infer<typeof shareGrantSchema>;

export const shareListResponseSchema = z.object({ shares: z.array(shareGrantSchema) });
export type ShareListResponse = z.infer<typeof shareListResponseSchema>;

export const createShareRequestSchema = z.object({ email: z.string(), role: shareRoleSchema.optional() });
export type CreateShareRequest = z.infer<typeof createShareRequestSchema>;

export const updateShareRoleRequestSchema = z.object({ role: shareRoleSchema });
export type UpdateShareRoleRequest = z.infer<typeof updateShareRoleRequestSchema>;

export const updateShareRoleResponseSchema = z.object({ id: z.string().min(1), role: shareRoleSchema });
export type UpdateShareRoleResponse = z.infer<typeof updateShareRoleResponseSchema>;

export const linkRowSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  revokedAt: z.string().nullable(),
  name: z.string().nullable().optional(),
  showComments: z.boolean().optional(),
  pinnedRevisionId: z.string().nullable().optional(),
  pinnedRevisionNumber: z.number().int().positive().nullable().optional(),
  pinnedPublishedAt: z.string().nullable().optional(),
  pinnedTitle: z.string().nullable().optional(),
  tabs: z.array(z.string()).nullable().optional(),
  pinnedRevisions: z.record(z.string(), z.string()).nullable().optional(),
  downloads: z.boolean().optional(),
  showGeneration: z.boolean().optional(),
});
export type LinkRow = z.infer<typeof linkRowSchema>;

export const linkListResponseSchema = z.object({ links: z.array(linkRowSchema) });
export type LinkListResponse = z.infer<typeof linkListResponseSchema>;

export const linkRevealSchema = z.object({
  id: z.string().optional(),
  url: z.string(),
  token: z.string(),
  name: z.string().nullable().optional(),
  showComments: z.boolean().optional(),
  pinnedRevisionId: z.string().nullable().optional(),
  pinnedRevisionNumber: z.number().int().positive().nullable().optional(),
  tabs: z.array(z.string()).nullable().optional(),
  pinnedRevisions: z.record(z.string(), z.string()).nullable().optional(),
  downloads: z.boolean().optional(),
  showGeneration: z.boolean().optional(),
});

export const createLinkRequestSchema = z.object({
  name: z.string().max(80).nullable().optional(),
  pinnedRevisionId: z.string().min(1).nullable().optional(),
  pinnedRevisions: z.record(z.string(), z.string().min(1)).nullable().optional(),
  tabs: z.array(z.string().min(1)).optional(),
  downloads: z.boolean().optional(),
  allowDownloads: z.boolean().optional(),
  showGeneration: z.boolean().optional(),
  showComments: z.boolean().optional(),
});
export type CreateLinkRequest = z.infer<typeof createLinkRequestSchema>;
export type LinkReveal = z.infer<typeof linkRevealSchema>;

export const linkCommentsResponseSchema = z.object({ comments: z.array(commentThreadSchema) });
export type LinkCommentsResponse = z.infer<typeof linkCommentsResponseSchema>;
