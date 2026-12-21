import { z } from "zod";

export const DOC_SYNC_PROTOCOL_VERSION = 1 as const;
export const DOC_SYNC_MESSAGE_TYPE = 2 as const;

const REQUEST_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const CONTEXT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const TAB_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export const docSyncActorSchema = z
  .object({
    authorId: z.string().min(1).max(200),
    authorKind: z.enum(["person", "agent"]),
    surface: z.enum(["web", "mcp", "plugin", "api"]),
    sessionId: z.string().regex(CONTEXT_PATTERN),
    incarnation: z.string().regex(CONTEXT_PATTERN),
  })
  .strict();
export type DocSyncActor = z.infer<typeof docSyncActorSchema>;

export const docSyncBaseSchema = z
  .object({
    tabId: z.string().min(1).max(128),
    seq: z.number().int().nonnegative(),
  })
  .strict();
export type DocSyncBase = z.infer<typeof docSyncBaseSchema>;

export const docSyncHelloSchema = z
  .object({
    type: z.literal("hello"),
    protocolVersion: z.literal(DOC_SYNC_PROTOCOL_VERSION),
    sessionId: z.string().regex(CONTEXT_PATTERN),
    incarnation: z.string().regex(CONTEXT_PATTERN),
  })
  .strict();
export type DocSyncHello = z.infer<typeof docSyncHelloSchema>;

export const docSyncRequestSchema = z
  .object({
    type: z.literal("request"),
    protocolVersion: z.literal(DOC_SYNC_PROTOCOL_VERSION),
    requestKey: z.string().regex(REQUEST_KEY_PATTERN),
    artifactId: z.string().min(1).max(200),
    tabId: z.string().regex(TAB_ID_PATTERN),
    actor: docSyncActorSchema,
    bases: z.array(docSyncBaseSchema).min(1).max(64),
    operations: z.array(z.unknown()).min(1).max(50),
  })
  .strict();
export type DocSyncRequest = z.infer<typeof docSyncRequestSchema>;

export const docSyncTabResultSchema = z
  .object({
    tabId: z.string().min(1).max(128),
    seq: z.number().int().nonnegative(),
    digest: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
export type DocSyncTabResult = z.infer<typeof docSyncTabResultSchema>;

const docSyncAckBase = {
  type: z.literal("ack"),
  protocolVersion: z.literal(DOC_SYNC_PROTOCOL_VERSION),
  requestKey: z.string().regex(REQUEST_KEY_PATTERN),
  artifactId: z.string().min(1).max(200),
  tabId: z.string().regex(TAB_ID_PATTERN),
};

export const docSyncAckSchema = z.discriminatedUnion("status", [
  z
    .object({
      ...docSyncAckBase,
      status: z.literal("applied"),
      replayed: z.boolean(),
      recovered: z.boolean(),
      incarnationReplaced: z.boolean(),
      tabs: z.array(docSyncTabResultSchema),
      documentDigest: z.string().regex(/^[0-9a-f]{64}$/),
      transactionIds: z.array(z.string().min(1)),
    })
    .strict(),
  z
    .object({
      ...docSyncAckBase,
      status: z.literal("conflict"),
      recoverable: z.literal(true),
      reason: z.string().min(1),
      currentSeq: z.number().int().nonnegative().optional(),
      currentSourceSeq: z.number().int().nonnegative().optional(),
      currentTargetSeq: z.number().int().nonnegative().optional(),
      failedTabId: z.string().min(1).max(128).optional(),
      detail: z.record(z.string(), z.unknown()).optional(),
    })
    .strict(),
  z
    .object({
      ...docSyncAckBase,
      status: z.literal("rejected"),
      kind: z.string().min(1),
      reason: z.string().min(1),
      opIndex: z.number().int().nonnegative().optional(),
      failedTabId: z.string().min(1).max(128).optional(),
      nodeId: z.string().min(1).max(128).optional(),
      pointer: z.string().optional(),
      detail: z.record(z.string(), z.unknown()).optional(),
    })
    .strict(),
]);
export type DocSyncAck = z.infer<typeof docSyncAckSchema>;

export const docSyncTitleSchema = z
  .object({
    type: z.literal("title"),
    protocolVersion: z.literal(DOC_SYNC_PROTOCOL_VERSION),
    artifactId: z.string().min(1).max(200),
    title: z.string().min(1).max(200),
  })
  .strict();
export type DocSyncTitle = z.infer<typeof docSyncTitleSchema>;

export const docSyncClientMessageSchema = z.discriminatedUnion("type", [
  docSyncHelloSchema,
  docSyncRequestSchema,
]);
export type DocSyncClientMessage = z.infer<typeof docSyncClientMessageSchema>;

export const docSyncOutboxEntrySchema = z
  .object({
    request: docSyncRequestSchema,
    createdAt: z.string().min(1),
    state: z.enum(["pending", "conflict"]),
    ack: docSyncAckSchema.optional(),
  })
  .strict();
export type DocSyncOutboxEntry = z.infer<typeof docSyncOutboxEntrySchema>;

export const docSyncOutboxSchema = z.array(docSyncOutboxEntrySchema);
export type DocSyncOutbox = z.infer<typeof docSyncOutboxSchema>;

export const docSyncSaveStatusSchema = z.enum(["saved", "unconfirmed", "conflict"]);
export type DocSyncSaveStatus = z.infer<typeof docSyncSaveStatusSchema>;
