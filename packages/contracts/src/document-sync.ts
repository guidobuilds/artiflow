import { z } from "zod";

export const DOC_V2_SYNC_PROTOCOL_VERSION = 1 as const;
export const DOC_V2_SYNC_MESSAGE_TYPE = 2 as const;

const REQUEST_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const CONTEXT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const TAB_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export const docV2SyncActorSchema = z
  .object({
    authorId: z.string().min(1).max(200),
    authorKind: z.enum(["person", "agent"]),
    surface: z.enum(["web", "mcp", "plugin", "api"]),
    sessionId: z.string().regex(CONTEXT_PATTERN),
    incarnation: z.string().regex(CONTEXT_PATTERN),
  })
  .strict();
export type DocV2SyncActor = z.infer<typeof docV2SyncActorSchema>;

export const docV2SyncBaseSchema = z
  .object({
    tabId: z.string().min(1).max(128),
    seq: z.number().int().nonnegative(),
  })
  .strict();
export type DocV2SyncBase = z.infer<typeof docV2SyncBaseSchema>;

export const docV2SyncHelloSchema = z
  .object({
    type: z.literal("hello"),
    protocolVersion: z.literal(DOC_V2_SYNC_PROTOCOL_VERSION),
    sessionId: z.string().regex(CONTEXT_PATTERN),
    incarnation: z.string().regex(CONTEXT_PATTERN),
  })
  .strict();
export type DocV2SyncHello = z.infer<typeof docV2SyncHelloSchema>;

export const docV2SyncRequestSchema = z
  .object({
    type: z.literal("request"),
    protocolVersion: z.literal(DOC_V2_SYNC_PROTOCOL_VERSION),
    requestKey: z.string().regex(REQUEST_KEY_PATTERN),
    artifactId: z.string().min(1).max(200),
    tabId: z.string().regex(TAB_ID_PATTERN),
    actor: docV2SyncActorSchema,
    bases: z.array(docV2SyncBaseSchema).min(1).max(64),
    operations: z.array(z.unknown()).min(1).max(50),
  })
  .strict();
export type DocV2SyncRequest = z.infer<typeof docV2SyncRequestSchema>;

export const docV2SyncTabResultSchema = z
  .object({
    tabId: z.string().min(1).max(128),
    seq: z.number().int().nonnegative(),
    digest: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
export type DocV2SyncTabResult = z.infer<typeof docV2SyncTabResultSchema>;

const docV2SyncAckBase = {
  type: z.literal("ack"),
  protocolVersion: z.literal(DOC_V2_SYNC_PROTOCOL_VERSION),
  requestKey: z.string().regex(REQUEST_KEY_PATTERN),
  artifactId: z.string().min(1).max(200),
  tabId: z.string().regex(TAB_ID_PATTERN),
};

export const docV2SyncAckSchema = z.discriminatedUnion("status", [
  z
    .object({
      ...docV2SyncAckBase,
      status: z.literal("applied"),
      replayed: z.boolean(),
      recovered: z.boolean(),
      incarnationReplaced: z.boolean(),
      tabs: z.array(docV2SyncTabResultSchema),
      documentDigest: z.string().regex(/^[0-9a-f]{64}$/),
      transactionIds: z.array(z.string().min(1)),
    })
    .strict(),
  z
    .object({
      ...docV2SyncAckBase,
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
      ...docV2SyncAckBase,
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
export type DocV2SyncAck = z.infer<typeof docV2SyncAckSchema>;

export const docV2SyncTitleSchema = z
  .object({
    type: z.literal("title"),
    protocolVersion: z.literal(DOC_V2_SYNC_PROTOCOL_VERSION),
    artifactId: z.string().min(1).max(200),
    title: z.string().min(1).max(200),
  })
  .strict();
export type DocV2SyncTitle = z.infer<typeof docV2SyncTitleSchema>;

export const docV2SyncClientMessageSchema = z.discriminatedUnion("type", [
  docV2SyncHelloSchema,
  docV2SyncRequestSchema,
]);
export type DocV2SyncClientMessage = z.infer<typeof docV2SyncClientMessageSchema>;

export const docV2SyncOutboxEntrySchema = z
  .object({
    request: docV2SyncRequestSchema,
    createdAt: z.string().min(1),
    state: z.enum(["pending", "conflict"]),
    ack: docV2SyncAckSchema.optional(),
  })
  .strict();
export type DocV2SyncOutboxEntry = z.infer<typeof docV2SyncOutboxEntrySchema>;

export const docV2SyncOutboxSchema = z.array(docV2SyncOutboxEntrySchema);
export type DocV2SyncOutbox = z.infer<typeof docV2SyncOutboxSchema>;

export const docV2SyncSaveStatusSchema = z.enum(["saved", "unconfirmed", "conflict"]);
export type DocV2SyncSaveStatus = z.infer<typeof docV2SyncSaveStatusSchema>;
