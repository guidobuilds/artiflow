import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { MAX_COMMENT_BODY, MAX_COMMENT_QUOTE } from "@artiflow/contracts/comments";
import { ARTIFACT_KINDS, DEFAULT_ARTIFACT_KIND } from "@artiflow/domain/kinds";
import { DOC_V2_LIMITS } from "@artiflow/domain/doc-v2";
import {
  DOC_V2_SUGGESTION_CATEGORIES,
  DOC_V2_SUGGESTION_INTERVENTION_MAX_CHARS,
  DOC_V2_SUGGESTION_STATUSES,
  DOC_V2_SUGGESTION_SURFACES,
  DOC_V2_SUGGESTION_VERDICTS,
} from "@artiflow/domain/doc-v2-suggestions";
import { DEFAULT_SHARE_ROLE, SHARE_ROLES } from "@artiflow/contracts/shares";
import {
  DOC_V2_NOTIFICATION_ACTOR_KINDS,
  DOC_V2_NOTIFICATION_INTERVENTION_KEY_MAX_CHARS,
  DOC_V2_NOTIFICATION_KINDS,
  DOC_V2_NOTIFICATION_SURFACES,
  DOC_V2_NOTIFICATION_TARGET_KEYS,
} from "@artiflow/domain/doc-v2-notifications";
import {
  DOCUMENT_AUTHOR_KINDS,
  DOCUMENT_FORMAT_VERSION,
  DOCUMENT_SUGGESTION_STATUSES,
  DOCUMENT_V2_CONTEXT_MAX_CHARS,
  DOCUMENT_V2_PROTECTION_ACTIONS,
  DOCUMENT_V2_REQUEST_KEY_MAX_CHARS,
  DOCUMENT_V2_SURFACES,
  DOCUMENT_V2_VERSION_ACTIONS,
  DOCUMENT_V2_VERSION_KINDS,
  DOCUMENT_V2_VERSION_NAME_MAX_CHARS,
} from "../../../domain/documents/constants.ts";
import { user } from "./schema.ts";

export const MAX_ARTIFACT_BYTES = 16_777_216;
export const MAX_CHUNK_BYTES = 1_048_576;
export const MAX_ASSET_BYTES = 2_097_152;
export const ASSET_CONTENT_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export const STAGING_TTL_MINUTES = 60;
export const DOCUMENT_OPERATION_RESULTS = ["applied", "rejected"] as const;

export { ARTIFACT_KINDS, DEFAULT_ARTIFACT_KIND };
export {
  DOCUMENT_FORMAT_VERSION,
  DOCUMENT_AUTHOR_KINDS,
  DOCUMENT_SUGGESTION_STATUSES,
  DOCUMENT_V2_CONTEXT_MAX_CHARS,
  DOCUMENT_V2_PROTECTION_ACTIONS,
  DOCUMENT_V2_REQUEST_KEY_MAX_CHARS,
  DOCUMENT_V2_SURFACES,
  DOCUMENT_V2_VERSION_ACTIONS,
  DOCUMENT_V2_VERSION_KINDS,
  DOCUMENT_V2_VERSION_NAME_MAX_CHARS,
};
export { SHARE_ROLES, DEFAULT_SHARE_ROLE };

const date = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const ownerRef = (name: string) =>
  text(name)
    .notNull()
    .references(() => user.id, { onDelete: "cascade" });
const hexSha256 = (column: string) => sql`${sql.identifier(column)} ~ '^[0-9a-f]{64}$'`;
const atMost = (column: string, cap: number) => sql`${sql.identifier(column)} <= ${sql.raw(String(cap))}`;

export const artifacts = pgTable(
  "artifacts",
  {
    id: text("id").primaryKey(),
    ownerId: ownerRef("ownerId"),
    title: text("title"),
    currentRevisionId: text("currentRevisionId").references((): AnyPgColumn => artifactRevisions.id, {
      onDelete: "set null",
    }),
    observedSizeBytes: integer("observedSizeBytes"),
    publishedSeq: integer("publishedSeq").notNull().default(0),
    kind: text("kind").notNull().default(DEFAULT_ARTIFACT_KIND),
    deletedAt: date("deletedAt"),
    createdAt: date("createdAt").notNull().defaultNow(),
    updatedAt: date("updatedAt").notNull().defaultNow(),
  },
  (table) => [
    index("artifacts_ownerId_idx").on(table.ownerId),
    check("artifacts_observedSizeBytes_cap_check", atMost("observedSizeBytes", MAX_ARTIFACT_BYTES)),
    check("artifacts_kind_check", sql`${sql.identifier("kind")} in ('html', 'markdown', 'canvas', 'deck')`),
    check("artifacts_publishedSeq_check", sql`${sql.identifier("publishedSeq")} >= 0`),
  ],
);

export const artifactRevisions = pgTable(
  "artifactRevisions",
  {
    id: text("id").primaryKey(),
    artifactId: text("artifactId")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    tabId: text("tabId").notNull().default("main"),
    revision: integer("revision").notNull(),
    formatVersion: integer("formatVersion").notNull().default(DOCUMENT_FORMAT_VERSION),
    seqFrom: integer("seqFrom").notNull().default(0),
    seqTo: integer("seqTo").notNull().default(0),
    sizeBytes: integer("sizeBytes").notNull(),
    sha256: text("sha256").notNull(),
    storageKey: text("storageKey").notNull(),
    blockIndex: jsonb("blockIndex"),
    createdAt: date("createdAt").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("artifactRevisions_artifactId_tabId_revision_unique").on(table.artifactId, table.tabId, table.revision),
    index("artifactRevisions_storageKey_idx").on(table.storageKey),
    check("artifactRevisions_sizeBytes_cap_check", atMost("sizeBytes", MAX_ARTIFACT_BYTES)),
    check("artifactRevisions_sha256_hex_check", hexSha256("sha256")),
    check("artifactRevisions_formatVersion_check", sql`${sql.identifier("formatVersion")} >= 1`),
    check("artifactRevisions_formatVersion_allowlist_check", sql`${sql.identifier("formatVersion")} in (1, 2)`),
    check(
      "artifactRevisions_seqRange_check",
      sql`${sql.identifier("seqFrom")} >= 0 and ${sql.identifier("seqTo")} >= ${sql.identifier("seqFrom")}`,
    ),
  ],
);

export const artifactUploads = pgTable(
  "artifactUploads",
  {
    id: text("id").primaryKey(),
    ownerId: ownerRef("ownerId"),
    declaredSizeBytes: integer("declaredSizeBytes").notNull(),
    declaredSha256: text("declaredSha256").notNull(),
    expiresAt: date("expiresAt").notNull(),
    status: text("status").notNull().default("open"),
    createdAt: date("createdAt").notNull().defaultNow(),
  },
  (table) => [
    index("artifactUploads_expiresAt_idx").on(table.expiresAt),
    index("artifactUploads_ownerId_idx").on(table.ownerId),
    check("artifactUploads_status_check", sql`${sql.identifier("status")} in ('open', 'complete', 'aborted')`),
    check("artifactUploads_declaredSha256_hex_check", hexSha256("declaredSha256")),
  ],
);

export const artifactChunks = pgTable(
  "artifactChunks",
  {
    id: text("id").primaryKey(),
    uploadId: text("uploadId")
      .notNull()
      .references(() => artifactUploads.id, { onDelete: "cascade" }),
    chunkIndex: integer("chunkIndex").notNull(),
    sizeBytes: integer("sizeBytes").notNull(),
    sha256: text("sha256").notNull(),
    createdAt: date("createdAt").notNull().defaultNow(),
  },
  (table) => [
    index("artifactChunks_uploadId_idx").on(table.uploadId),
    uniqueIndex("artifactChunks_uploadId_chunkIndex_unique").on(table.uploadId, table.chunkIndex),
    check("artifactChunks_sizeBytes_cap_check", atMost("sizeBytes", MAX_CHUNK_BYTES)),
    check("artifactChunks_sha256_hex_check", hexSha256("sha256")),
  ],
);

export const assets = pgTable(
  "assets",
  {
    sha256: text("sha256").primaryKey(),
    sizeBytes: integer("sizeBytes").notNull(),
    contentType: text("contentType").notNull(),
    storageKey: text("storageKey").notNull(),
    createdAt: date("createdAt").notNull().defaultNow(),
  },
  () => [
    check("assets_sizeBytes_cap_check", atMost("sizeBytes", MAX_ASSET_BYTES)),
    check("assets_sha256_hex_check", hexSha256("sha256")),
    check(
      "assets_contentType_check",
      sql`${sql.identifier("contentType")} in (${sql.raw(ASSET_CONTENT_TYPES.map((type) => `'${type}'`).join(", "))})`,
    ),
  ],
);

export const artifactAssets = pgTable(
  "artifactAssets",
  {
    artifactId: text("artifactId")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    assetSha256: text("assetSha256")
      .notNull()
      .references(() => assets.sha256, { onDelete: "cascade" }),
    firstSeenAt: date("firstSeenAt").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.artifactId, table.assetSha256] }),
    index("artifactAssets_assetSha256_idx").on(table.assetSha256),
  ],
);

export const artifactShares = pgTable(
  "artifactShares",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    artifactId: text("artifactId")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    sharedWithUserId: text("sharedWithUserId")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    grantedByUserId: text("grantedByUserId")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").notNull().default(DEFAULT_SHARE_ROLE),
    createdAt: date("createdAt").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("artifactShares_artifactId_sharedWithUserId_unique").on(table.artifactId, table.sharedWithUserId),
    index("artifactShares_sharedWithUserId_idx").on(table.sharedWithUserId),
    index("artifactShares_artifactId_idx").on(table.artifactId),
    check("artifactShares_role_check", sql`${sql.identifier("role")} in ('reader', 'editor', 'commenter')`),
  ],
);

export { MAX_COMMENT_BODY, MAX_COMMENT_QUOTE };
export const COMMENT_ANCHOR_KINDS = [
  "text-range",
  "element",
  "page-point",
  "board-point",
  "slide-point",
  "artboard-point",
  "interior-point",
] as const;
export const artifactComments = pgTable(
  "artifactComments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    artifactId: text("artifactId")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    authorId: ownerRef("authorId"),
    parentId: uuid("parentId").references((): AnyPgColumn => artifactComments.id, { onDelete: "cascade" }),
    anchor: jsonb("anchor"),
    tabId: text("tabId"),
    revisionId: text("revisionId").references((): AnyPgColumn => artifactRevisions.id, { onDelete: "set null" }),
    resolvedBy: text("resolvedBy").references(() => user.id, { onDelete: "set null" }),
    assigneeId: text("assigneeId").references(() => user.id, { onDelete: "set null" }),
    body: text("body").notNull(),
    mentions: jsonb("mentions")
      .notNull()
      .default(sql`'[]'::jsonb`),
    reactions: jsonb("reactions")
      .notNull()
      .default(sql`'[]'::jsonb`),
    readBy: jsonb("readBy")
      .notNull()
      .default(sql`'[]'::jsonb`),
    editedAt: date("editedAt"),
    resolvedAt: date("resolvedAt"),
    createdAt: date("createdAt").notNull().defaultNow(),
    updatedAt: date("updatedAt").notNull().defaultNow(),
  },
  (table) => [
    index("artifactComments_artifactId_idx").on(table.artifactId),
    index("artifactComments_parentId_idx").on(table.parentId),
    index("artifactComments_artifactId_tabId_idx").on(table.artifactId, table.tabId),
    check("artifactComments_tabId_check", sql`${sql.identifier("tabId")} ~ '^[a-z0-9][a-z0-9_-]{0,31}$'`),
    check(
      "artifactComments_reply_tab_check",
      sql`${sql.identifier("parentId")} is null or ${sql.identifier("tabId")} is null`,
    ),
    check(
      "artifactComments_root_anchor_check",
      sql`(${sql.identifier("parentId")} is null and ${sql.identifier("anchor")} is not null) or (${sql.identifier("parentId")} is not null and ${sql.identifier("anchor")} is null)`,
    ),
    check(
      "artifactComments_anchor_kind_check",
      sql`${sql.identifier("anchor")} is null or ${sql.identifier("anchor")} ->> 'kind' in ('text-range', 'doc-v2', 'block', 'element', 'page-point', 'board-point', 'slide-point', 'artboard-point', 'interior-point')`,
    ),
    check(
      "artifactComments_body_cap_check",
      sql`char_length(${sql.identifier("body")}) <= ${sql.raw(String(MAX_COMMENT_BODY))}`,
    ),
    check(
      "artifactComments_quote_cap_check",
      sql`${sql.identifier("anchor")} is null or char_length(${sql.identifier("anchor")} ->> 'quotedText') <= ${sql.raw(String(MAX_COMMENT_QUOTE))}`,
    ),
    check("artifactComments_mentions_array_check", sql`jsonb_typeof(${sql.identifier("mentions")}) = 'array'`),
    check("artifactComments_reactions_array_check", sql`jsonb_typeof(${sql.identifier("reactions")}) = 'array'`),
    check("artifactComments_readBy_array_check", sql`jsonb_typeof(${sql.identifier("readBy")}) = 'array'`),
    check(
      "artifactComments_reply_assignee_check",
      sql`${sql.identifier("parentId")} is null or ${sql.identifier("assigneeId")} is null`,
    ),
  ],
);

export const artifactPublicLinks = pgTable(
  "artifactPublicLinks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    artifactId: text("artifactId")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    tokenHash: text("tokenHash").notNull(),
    name: text("name"),
    revokedAt: date("revokedAt"),
    rotatedFromId: uuid("rotatedFromId").references((): AnyPgColumn => artifactPublicLinks.id, {
      onDelete: "set null",
    }),
    showComments: boolean("showComments").notNull().default(false),
    pinnedRevisionId: text("pinnedRevisionId").references(() => artifactRevisions.id, { onDelete: "cascade" }),
    tabs: jsonb("tabs"),
    pinnedRevisions: jsonb("pinnedRevisions"),
    pinnedTitle: text("pinnedTitle"),
    downloads: boolean("downloads").notNull().default(false),
    showGeneration: boolean("showGeneration").notNull().default(true),
    createdAt: date("createdAt").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("artifactPublicLinks_tokenHash_unique").on(table.tokenHash),
    index("artifactPublicLinks_artifactId_idx").on(table.artifactId),
    check("artifactPublicLinks_tokenHash_hex_check", hexSha256("tokenHash")),
    check(
      "artifactPublicLinks_tabs_array_check",
      sql`${sql.identifier("tabs")} is null or jsonb_typeof(${sql.identifier("tabs")}) = 'array'`,
    ),
    check(
      "artifactPublicLinks_pinnedRevisions_object_check",
      sql`${sql.identifier("pinnedRevisions")} is null or jsonb_typeof(${sql.identifier("pinnedRevisions")}) = 'object'`,
    ),
  ],
);

export const documentTabs = pgTable(
  "documentTabs",
  {
    artifactId: text("artifactId")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    tabId: text("tabId").notNull(),
    name: text("name").notNull(),
    position: integer("position").notNull(),
    publishedSeq: integer("publishedSeq").notNull().default(0),
    currentRevisionId: text("currentRevisionId"),
    createdAt: date("createdAt").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.artifactId, table.tabId] }),
    index("documentTabs_artifactId_position_idx").on(table.artifactId, table.position),
    check("documentTabs_tabId_check", sql`${sql.identifier("tabId")} ~ '^[a-z0-9][a-z0-9_-]{0,31}$'`),
    check("documentTabs_position_check", sql`${sql.identifier("position")} >= 0`),
    check("documentTabs_publishedSeq_check", sql`${sql.identifier("publishedSeq")} >= 0`),
  ],
);

export const documentTabTrash = pgTable(
  "documentTabTrash",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    artifactId: text("artifactId")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    tabId: text("tabId").notNull(),
    name: text("name").notNull(),
    position: integer("position").notNull(),
    formatVersion: integer("formatVersion").notNull(),
    seq: integer("seq").notNull(),
    state: jsonb("state").notNull(),
    anchors: jsonb("anchors")
      .notNull()
      .default(sql`'[]'::jsonb`),
    anchorMap: jsonb("anchorMap")
      .notNull()
      .default(sql`'{}'::jsonb`),
    protectedNodes: jsonb("protectedNodes")
      .notNull()
      .default(sql`'[]'::jsonb`),
    deletedAt: date("deletedAt").notNull().defaultNow(),
    deletedByUserId: text("deletedByUserId").references(() => user.id, { onDelete: "set null" }),
  },
  (table) => [
    index("documentTabTrash_artifactId_deletedAt_idx").on(table.artifactId, table.deletedAt),
    check("documentTabTrash_tabId_check", sql`${sql.identifier("tabId")} ~ '^[a-z0-9][a-z0-9_-]{0,31}$'`),
    check("documentTabTrash_position_check", sql`${sql.identifier("position")} >= 0`),
    check("documentTabTrash_seq_check", sql`${sql.identifier("seq")} >= 0`),
    check("documentTabTrash_formatVersion_allowlist_check", sql`${sql.identifier("formatVersion")} in (1, 2)`),
    check("documentTabTrash_anchors_array_check", sql`jsonb_typeof(${sql.identifier("anchors")}) = 'array'`),
    check("documentTabTrash_anchorMap_object_check", sql`jsonb_typeof(${sql.identifier("anchorMap")}) = 'object'`),
    check(
      "documentTabTrash_protectedNodes_array_check",
      sql`jsonb_typeof(${sql.identifier("protectedNodes")}) = 'array'`,
    ),
  ],
);

export const documentDrafts = pgTable(
  "documentDrafts",
  {
    artifactId: text("artifactId")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    tabId: text("tabId").notNull().default("main"),
    seq: integer("seq").notNull().default(0),
    formatVersion: integer("formatVersion").notNull().default(DOCUMENT_FORMAT_VERSION),
    state: jsonb("state").notNull(),
    anchors: jsonb("anchors")
      .notNull()
      .default(sql`'[]'::jsonb`),
    anchorMap: jsonb("anchorMap")
      .notNull()
      .default(sql`'{}'::jsonb`),
    protectedNodes: jsonb("protectedNodes")
      .notNull()
      .default(sql`'[]'::jsonb`),
    provenance: jsonb("provenance")
      .notNull()
      .default(sql`'{}'::jsonb`),
    updatedByUserId: text("updatedByUserId").references(() => user.id, { onDelete: "set null" }),
    updatedAt: date("updatedAt").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.artifactId, table.tabId] }),
    check("documentDrafts_seq_check", sql`${sql.identifier("seq")} >= 0`),
    check("documentDrafts_formatVersion_check", sql`${sql.identifier("formatVersion")} >= 1`),
    check("documentDrafts_formatVersion_allowlist_check", sql`${sql.identifier("formatVersion")} in (1, 2)`),
    check(
      "documentDrafts_kind_doc_check",
      sql`(((${sql.identifier("state")} ->> 'kind') is null) and (${sql.identifier("formatVersion")} = 1 or (${sql.identifier("formatVersion")} = 2 and ${sql.identifier("state")} ? 'scene'))) or (coalesce(${sql.identifier("state")} ->> 'kind', '') = 'doc' and ${sql.identifier("formatVersion")} = 2 and ${sql.identifier("state")} ? 'doc')`,
    ),
    check("documentDrafts_anchors_array_check", sql`jsonb_typeof(${sql.identifier("anchors")}) = 'array'`),
    check("documentDrafts_anchorMap_object_check", sql`jsonb_typeof(${sql.identifier("anchorMap")}) = 'object'`),
    check(
      "documentDrafts_protectedNodes_array_check",
      sql`jsonb_typeof(${sql.identifier("protectedNodes")}) = 'array'`,
    ),
    check("documentDrafts_provenance_object_check", sql`jsonb_typeof(${sql.identifier("provenance")}) = 'object'`),
  ],
);

export const documentOperations = pgTable(
  "documentOperations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    artifactId: text("artifactId")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    tabId: text("tabId").notNull().default("main"),
    seq: integer("seq").notNull(),
    baseSeq: integer("baseSeq").notNull(),
    authorKind: text("authorKind").notNull(),
    authorId: text("authorId").notNull(),
    ops: jsonb("ops").notNull(),
    payloadDigest: text("payloadDigest"),
    result: text("result").notNull(),
    idempotencyKey: text("idempotencyKey").notNull(),
    surface: text("surface"),
    transactionId: text("transactionId"),
    sessionId: text("sessionId"),
    incarnation: text("incarnation"),
    createdAt: date("createdAt").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("documentOperations_artifactId_tabId_seq_unique")
      .on(table.artifactId, table.tabId, table.seq)
      .where(sql`${sql.identifier("result")} = 'applied'`),
    uniqueIndex("documentOperations_idempotencyKey_unique").on(table.idempotencyKey),
    check("documentOperations_seq_check", sql`${sql.identifier("seq")} >= 0`),
    check("documentOperations_baseSeq_check", sql`${sql.identifier("baseSeq")} >= 0`),
    check("documentOperations_authorKind_check", sql`${sql.identifier("authorKind")} in ('person', 'agent')`),
    check("documentOperations_result_check", sql`${sql.identifier("result")} in ('applied', 'rejected')`),
    check(
      "documentOperations_ops_log_check",
      sql`jsonb_typeof(${sql.identifier("ops")}) = 'array' or (jsonb_typeof(${sql.identifier("ops")}) = 'object' and coalesce(${sql.identifier("ops")} ->> 'opFormat', '') = 'doc-v2' and coalesce(${sql.identifier("ops")} ->> 'schemaVersion', '') = '1' and coalesce(jsonb_typeof(${sql.identifier("ops")} -> 'ops'), '') = 'array')`,
    ),
    check(
      "documentOperations_doc_v2_provenance_check",
      sql`not (jsonb_typeof(${sql.identifier("ops")}) = 'object' and coalesce(${sql.identifier("ops")} ->> 'opFormat', '') = 'doc-v2') or (${sql.identifier("surface")} is not null and ${sql.identifier("transactionId")} is not null and ${sql.identifier("sessionId")} is not null and ${sql.identifier("incarnation")} is not null and ${sql.identifier("payloadDigest")} is not null)`,
    ),
    check(
      "documentOperations_surface_check",
      sql`${sql.identifier("surface")} is null or ${sql.identifier("surface")} in (${sql.raw(DOCUMENT_V2_SURFACES.map((surface) => `'${surface}'`).join(", "))})`,
    ),
    check(
      "documentOperations_transactionId_check",
      sql`${sql.identifier("transactionId")} is null or (char_length(${sql.identifier("transactionId")}) >= 1 and char_length(${sql.identifier("transactionId")}) <= ${sql.raw(String(DOCUMENT_V2_CONTEXT_MAX_CHARS))})`,
    ),
    check(
      "documentOperations_sessionId_check",
      sql`${sql.identifier("sessionId")} is null or (char_length(${sql.identifier("sessionId")}) >= 1 and char_length(${sql.identifier("sessionId")}) <= ${sql.raw(String(DOCUMENT_V2_CONTEXT_MAX_CHARS))})`,
    ),
    check(
      "documentOperations_incarnation_check",
      sql`${sql.identifier("incarnation")} is null or (char_length(${sql.identifier("incarnation")}) >= 1 and char_length(${sql.identifier("incarnation")}) <= ${sql.raw(String(DOCUMENT_V2_CONTEXT_MAX_CHARS))})`,
    ),
  ],
);

export const documentV2Requests = pgTable(
  "documentV2Requests",
  {
    requestKey: text("requestKey").primaryKey(),
    artifactId: text("artifactId")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    requestDigest: text("requestDigest").notNull(),
    authorId: text("authorId").notNull(),
    authorKind: text("authorKind").notNull(),
    surface: text("surface").notNull(),
    sessionId: text("sessionId").notNull(),
    incarnation: text("incarnation").notNull(),
    transactionIds: jsonb("transactionIds").notNull(),
    result: jsonb("result").notNull(),
    createdAt: date("createdAt").notNull().defaultNow(),
  },
  (table) => [
    index("documentV2Requests_artifactId_idx").on(table.artifactId),
    check(
      "documentV2Requests_requestKey_check",
      sql`char_length(${sql.identifier("requestKey")}) >= 1 and char_length(${sql.identifier("requestKey")}) <= ${sql.raw(String(DOCUMENT_V2_REQUEST_KEY_MAX_CHARS))}`,
    ),
    check("documentV2Requests_requestDigest_hex_check", hexSha256("requestDigest")),
    check("documentV2Requests_authorKind_check", sql`${sql.identifier("authorKind")} in ('person', 'agent')`),
    check(
      "documentV2Requests_surface_check",
      sql`${sql.identifier("surface")} in (${sql.raw(DOCUMENT_V2_SURFACES.map((surface) => `'${surface}'`).join(", "))})`,
    ),
    check(
      "documentV2Requests_sessionId_check",
      sql`char_length(${sql.identifier("sessionId")}) >= 1 and char_length(${sql.identifier("sessionId")}) <= ${sql.raw(String(DOCUMENT_V2_CONTEXT_MAX_CHARS))}`,
    ),
    check(
      "documentV2Requests_incarnation_check",
      sql`char_length(${sql.identifier("incarnation")}) >= 1 and char_length(${sql.identifier("incarnation")}) <= ${sql.raw(String(DOCUMENT_V2_CONTEXT_MAX_CHARS))}`,
    ),
    check(
      "documentV2Requests_transactionIds_array_check",
      sql`jsonb_typeof(${sql.identifier("transactionIds")}) = 'array'`,
    ),
    check("documentV2Requests_result_object_check", sql`jsonb_typeof(${sql.identifier("result")}) = 'object'`),
  ],
);

export const documentV2Versions = pgTable(
  "documentV2Versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    versionId: uuid("versionId").notNull(),
    artifactId: text("artifactId")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    action: text("action").notNull(),
    name: text("name"),
    tabId: text("tabId").notNull(),
    seq: integer("seq").notNull(),
    state: jsonb("state").notNull(),
    anchors: jsonb("anchors")
      .notNull()
      .default(sql`'[]'::jsonb`),
    anchorMap: jsonb("anchorMap")
      .notNull()
      .default(sql`'{}'::jsonb`),
    authorId: text("authorId").notNull(),
    authorKind: text("authorKind").notNull(),
    surface: text("surface").notNull(),
    sessionId: text("sessionId").notNull(),
    incarnation: text("incarnation").notNull(),
    restoredFromVersionId: text("restoredFromVersionId"),
    createdAt: date("createdAt").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("documentV2Versions_versionId_tabId_unique").on(table.versionId, table.tabId),
    index("documentV2Versions_artifactId_createdAt_idx").on(table.artifactId, table.createdAt),
    check(
      "documentV2Versions_kind_check",
      sql`${sql.identifier("kind")} in (${sql.raw(DOCUMENT_V2_VERSION_KINDS.map((kind) => `'${kind}'`).join(", "))})`,
    ),
    check(
      "documentV2Versions_action_check",
      sql`${sql.identifier("action")} in (${sql.raw(DOCUMENT_V2_VERSION_ACTIONS.map((action) => `'${action}'`).join(", "))})`,
    ),
    check(
      "documentV2Versions_name_check",
      sql`(${sql.identifier("kind")} = 'named' and ${sql.identifier("action")} = 'named' and ${sql.identifier("name")} is not null and char_length(${sql.identifier("name")}) >= 1 and char_length(${sql.identifier("name")}) <= ${sql.raw(String(DOCUMENT_V2_VERSION_NAME_MAX_CHARS))}) or (${sql.identifier("kind")} = 'automatic' and ${sql.identifier("action")} in ('edit', 'restore') and ${sql.identifier("name")} is null)`,
    ),
    check("documentV2Versions_tabId_check", sql`${sql.identifier("tabId")} ~ '^[a-z0-9][a-z0-9_-]{0,31}$'`),
    check("documentV2Versions_seq_check", sql`${sql.identifier("seq")} >= 0`),
    check(
      "documentV2Versions_state_doc_check",
      sql`jsonb_typeof(${sql.identifier("state")}) = 'object' and coalesce(${sql.identifier("state")} ->> 'kind', '') = 'doc' and coalesce(${sql.identifier("state")} ->> 'formatVersion', '') = '2'`,
    ),
    check("documentV2Versions_anchors_array_check", sql`jsonb_typeof(${sql.identifier("anchors")}) = 'array'`),
    check("documentV2Versions_anchorMap_object_check", sql`jsonb_typeof(${sql.identifier("anchorMap")}) = 'object'`),
    check("documentV2Versions_authorKind_check", sql`${sql.identifier("authorKind")} in ('person', 'agent')`),
    check(
      "documentV2Versions_surface_check",
      sql`${sql.identifier("surface")} in (${sql.raw(DOCUMENT_V2_SURFACES.map((surface) => `'${surface}'`).join(", "))})`,
    ),
    check(
      "documentV2Versions_sessionId_check",
      sql`char_length(${sql.identifier("sessionId")}) >= 1 and char_length(${sql.identifier("sessionId")}) <= ${sql.raw(String(DOCUMENT_V2_CONTEXT_MAX_CHARS))}`,
    ),
    check(
      "documentV2Versions_incarnation_check",
      sql`char_length(${sql.identifier("incarnation")}) >= 1 and char_length(${sql.identifier("incarnation")}) <= ${sql.raw(String(DOCUMENT_V2_CONTEXT_MAX_CHARS))}`,
    ),
    check(
      "documentV2Versions_restoredFrom_check",
      sql`${sql.identifier("restoredFromVersionId")} is null or char_length(${sql.identifier("restoredFromVersionId")}) <= 128`,
    ),
  ],
);

export const documentV2ProtectionEvents = pgTable(
  "documentV2ProtectionEvents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    artifactId: text("artifactId")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    tabId: text("tabId").notNull(),
    nodeId: text("nodeId").notNull(),
    action: text("action").notNull(),
    authorId: text("authorId").notNull(),
    authorKind: text("authorKind").notNull(),
    surface: text("surface").notNull(),
    sessionId: text("sessionId").notNull(),
    incarnation: text("incarnation").notNull(),
    createdAt: date("createdAt").notNull().defaultNow(),
  },
  (table) => [
    index("documentV2ProtectionEvents_artifactId_createdAt_idx").on(table.artifactId, table.createdAt),
    check("documentV2ProtectionEvents_tabId_check", sql`${sql.identifier("tabId")} ~ '^[a-z0-9][a-z0-9_-]{0,31}$'`),
    check("documentV2ProtectionEvents_nodeId_check", sql`${sql.identifier("nodeId")} ~ '^n_[0-9a-f]{32}$'`),
    check(
      "documentV2ProtectionEvents_action_check",
      sql`${sql.identifier("action")} in (${sql.raw(DOCUMENT_V2_PROTECTION_ACTIONS.map((action) => `'${action}'`).join(", "))})`,
    ),
    check("documentV2ProtectionEvents_authorKind_check", sql`${sql.identifier("authorKind")} in ('person', 'agent')`),
    check(
      "documentV2ProtectionEvents_surface_check",
      sql`${sql.identifier("surface")} in (${sql.raw(DOCUMENT_V2_SURFACES.map((surface) => `'${surface}'`).join(", "))})`,
    ),
    check(
      "documentV2ProtectionEvents_sessionId_check",
      sql`char_length(${sql.identifier("sessionId")}) >= 1 and char_length(${sql.identifier("sessionId")}) <= ${sql.raw(String(DOCUMENT_V2_CONTEXT_MAX_CHARS))}`,
    ),
    check(
      "documentV2ProtectionEvents_incarnation_check",
      sql`char_length(${sql.identifier("incarnation")}) >= 1 and char_length(${sql.identifier("incarnation")}) <= ${sql.raw(String(DOCUMENT_V2_CONTEXT_MAX_CHARS))}`,
    ),
  ],
);

export const documentV2Suggestions = pgTable(
  "documentV2Suggestions",
  {
    id: text("id").primaryKey(),
    artifactId: text("artifactId")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    tabId: text("tabId").notNull().default("main"),
    status: text("status").notNull().default("open"),
    authorId: text("authorId").notNull(),
    authorKind: text("authorKind").notNull(),
    surface: text("surface").notNull(),
    sessionId: text("sessionId").notNull(),
    incarnation: text("incarnation").notNull(),
    baseSeq: integer("baseSeq").notNull(),
    baseDigest: text("baseDigest").notNull(),
    category: text("category").notNull(),
    intervention: text("intervention"),
    members: jsonb("members").notNull(),
    operations: jsonb("operations").notNull(),
    original: jsonb("original").notNull(),
    proposed: jsonb("proposed").notNull(),
    sectionNodeId: text("sectionNodeId"),
    anchorNodeId: text("anchorNodeId"),
    asOf: text("asOf").notNull(),
    createdAt: date("createdAt").notNull().defaultNow(),
    decidedAt: date("decidedAt"),
    decidedBy: text("decidedBy"),
    decidedKind: text("decidedKind"),
    decidedSurface: text("decidedSurface"),
    decidedSessionId: text("decidedSessionId"),
    decidedIncarnation: text("decidedIncarnation"),
  },
  (table) => [
    index("documentV2Suggestions_artifactId_tabId_status_idx").on(table.artifactId, table.tabId, table.status),
    check("documentV2Suggestions_id_check", sql`${sql.identifier("id")} ~ '^sgv_[0-9a-z]{12}$'`),
    check("documentV2Suggestions_tabId_check", sql`${sql.identifier("tabId")} ~ '^[a-z0-9][a-z0-9_-]{0,31}$'`),
    check(
      "documentV2Suggestions_status_check",
      sql`${sql.identifier("status")} in (${sql.raw(DOC_V2_SUGGESTION_STATUSES.map((value) => `'${value}'`).join(", "))})`,
    ),
    check("documentV2Suggestions_authorKind_check", sql`${sql.identifier("authorKind")} in ('person', 'agent')`),
    check(
      "documentV2Suggestions_surface_check",
      sql`${sql.identifier("surface")} in (${sql.raw(DOC_V2_SUGGESTION_SURFACES.map((value) => `'${value}'`).join(", "))})`,
    ),
    check(
      "documentV2Suggestions_sessionId_check",
      sql`char_length(${sql.identifier("sessionId")}) >= 1 and char_length(${sql.identifier("sessionId")}) <= ${sql.raw(String(DOCUMENT_V2_CONTEXT_MAX_CHARS))}`,
    ),
    check(
      "documentV2Suggestions_incarnation_check",
      sql`char_length(${sql.identifier("incarnation")}) >= 1 and char_length(${sql.identifier("incarnation")}) <= ${sql.raw(String(DOCUMENT_V2_CONTEXT_MAX_CHARS))}`,
    ),
    check("documentV2Suggestions_baseSeq_check", sql`${sql.identifier("baseSeq")} >= 0`),
    check("documentV2Suggestions_baseDigest_hex_check", hexSha256("baseDigest")),
    check("documentV2Suggestions_asOf_hex_check", hexSha256("asOf")),
    check(
      "documentV2Suggestions_category_check",
      sql`${sql.identifier("category")} in (${sql.raw(DOC_V2_SUGGESTION_CATEGORIES.map((value) => `'${value}'`).join(", "))})`,
    ),
    check(
      "documentV2Suggestions_intervention_check",
      sql`${sql.identifier("intervention")} is null or (char_length(${sql.identifier("intervention")}) >= 1 and char_length(${sql.identifier("intervention")}) <= ${sql.raw(String(DOC_V2_SUGGESTION_INTERVENTION_MAX_CHARS))})`,
    ),
    check("documentV2Suggestions_members_array_check", sql`jsonb_typeof(${sql.identifier("members")}) = 'array'`),
    check(
      "documentV2Suggestions_operations_array_check",
      sql`jsonb_typeof(${sql.identifier("operations")}) = 'array' and jsonb_array_length(${sql.identifier("operations")}) >= 1 and jsonb_array_length(${sql.identifier("operations")}) <= ${sql.raw(String(DOC_V2_LIMITS.maxOpsPerBatch))}`,
    ),
    check("documentV2Suggestions_original_array_check", sql`jsonb_typeof(${sql.identifier("original")}) = 'array'`),
    check("documentV2Suggestions_proposed_array_check", sql`jsonb_typeof(${sql.identifier("proposed")}) = 'array'`),
    check(
      "documentV2Suggestions_sectionNodeId_check",
      sql`${sql.identifier("sectionNodeId")} is null or ${sql.identifier("sectionNodeId")} ~ '^n_[0-9a-f]{32}$'`,
    ),
    check(
      "documentV2Suggestions_anchorNodeId_check",
      sql`${sql.identifier("anchorNodeId")} is null or ${sql.identifier("anchorNodeId")} ~ '^n_[0-9a-f]{32}$'`,
    ),
    check(
      "documentV2Suggestions_decision_check",
      sql`(${sql.identifier("status")} = 'open' and ${sql.identifier("decidedAt")} is null and ${sql.identifier("decidedBy")} is null and ${sql.identifier("decidedKind")} is null and ${sql.identifier("decidedSurface")} is null and ${sql.identifier("decidedSessionId")} is null and ${sql.identifier("decidedIncarnation")} is null) or (${sql.identifier("status")} in ('accepted', 'rejected', 'withdrawn') and ${sql.identifier("decidedAt")} is not null and ${sql.identifier("decidedBy")} is not null and char_length(${sql.identifier("decidedBy")}) >= 1 and char_length(${sql.identifier("decidedBy")}) <= ${sql.raw(String(DOCUMENT_V2_CONTEXT_MAX_CHARS))} and ${sql.identifier("decidedKind")} in ('person', 'agent') and ${sql.identifier("decidedSurface")} in (${sql.raw(DOC_V2_SUGGESTION_SURFACES.map((value) => `'${value}'`).join(", "))}) and ${sql.identifier("decidedSessionId")} is not null and ${sql.identifier("decidedIncarnation")} is not null)`,
    ),
  ],
);

export const documentV2SuggestionRequests = pgTable(
  "documentV2SuggestionRequests",
  {
    requestKey: text("requestKey").primaryKey(),
    artifactId: text("artifactId")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    requestDigest: text("requestDigest").notNull(),
    verdict: text("verdict").notNull(),
    suggestionIds: jsonb("suggestionIds").notNull(),
    authorId: text("authorId").notNull(),
    authorKind: text("authorKind").notNull(),
    surface: text("surface").notNull(),
    sessionId: text("sessionId").notNull(),
    incarnation: text("incarnation").notNull(),
    result: jsonb("result").notNull(),
    createdAt: date("createdAt").notNull().defaultNow(),
  },
  (table) => [
    index("documentV2SuggestionRequests_artifactId_idx").on(table.artifactId),
    check(
      "documentV2SuggestionRequests_requestKey_check",
      sql`char_length(${sql.identifier("requestKey")}) >= 1 and char_length(${sql.identifier("requestKey")}) <= ${sql.raw(String(DOCUMENT_V2_REQUEST_KEY_MAX_CHARS))}`,
    ),
    check("documentV2SuggestionRequests_requestDigest_hex_check", hexSha256("requestDigest")),
    check(
      "documentV2SuggestionRequests_verdict_check",
      sql`${sql.identifier("verdict")} in (${sql.raw(DOC_V2_SUGGESTION_VERDICTS.map((value) => `'${value}'`).join(", "))})`,
    ),
    check(
      "documentV2SuggestionRequests_suggestionIds_array_check",
      sql`jsonb_typeof(${sql.identifier("suggestionIds")}) = 'array'`,
    ),
    check("documentV2SuggestionRequests_authorKind_check", sql`${sql.identifier("authorKind")} in ('person', 'agent')`),
    check(
      "documentV2SuggestionRequests_surface_check",
      sql`${sql.identifier("surface")} in (${sql.raw(DOC_V2_SUGGESTION_SURFACES.map((value) => `'${value}'`).join(", "))})`,
    ),
    check(
      "documentV2SuggestionRequests_sessionId_check",
      sql`char_length(${sql.identifier("sessionId")}) >= 1 and char_length(${sql.identifier("sessionId")}) <= ${sql.raw(String(DOCUMENT_V2_CONTEXT_MAX_CHARS))}`,
    ),
    check(
      "documentV2SuggestionRequests_incarnation_check",
      sql`char_length(${sql.identifier("incarnation")}) >= 1 and char_length(${sql.identifier("incarnation")}) <= ${sql.raw(String(DOCUMENT_V2_CONTEXT_MAX_CHARS))}`,
    ),
    check(
      "documentV2SuggestionRequests_result_object_check",
      sql`jsonb_typeof(${sql.identifier("result")}) = 'object'`,
    ),
  ],
);

export const documentConversionMaps = pgTable(
  "documentConversionMaps",
  {
    artifactId: text("artifactId")
      .primaryKey()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    formatVersion: integer("formatVersion").notNull().default(1),
    kind: text("kind").notNull().default("doc-v2-conversion-map"),
    schemaVersion: integer("schemaVersion").notNull().default(1),
    map: jsonb("map").notNull(),
    createdAt: date("createdAt").notNull().defaultNow(),
    updatedAt: date("updatedAt").notNull().defaultNow(),
  },
  () => [
    check("documentConversionMaps_formatVersion_check", sql`${sql.identifier("formatVersion")} = 1`),
    check("documentConversionMaps_kind_check", sql`${sql.identifier("kind")} = 'doc-v2-conversion-map'`),
    check("documentConversionMaps_schemaVersion_check", sql`${sql.identifier("schemaVersion")} = 1`),
    check("documentConversionMaps_map_object_check", sql`jsonb_typeof(${sql.identifier("map")}) = 'object'`),
    check(
      "documentConversionMaps_map_envelope_check",
      sql`coalesce(${sql.identifier("map")} ->> 'formatVersion', '') = '1' and coalesce(${sql.identifier("map")} ->> 'kind', '') = 'doc-v2-conversion-map' and coalesce(${sql.identifier("map")} ->> 'schemaVersion', '') = '1'`,
    ),
    check(
      "documentConversionMaps_map_artifactId_check",
      sql`coalesce(${sql.identifier("map")} ->> 'artifactId', '') = ${sql.identifier("artifactId")}`,
    ),
    check(
      "documentConversionMaps_map_tabs_object_check",
      sql`coalesce(jsonb_typeof(${sql.identifier("map")} -> 'tabs'), '') = 'object'`,
    ),
  ],
);

export const documentBlocks = pgTable(
  "documentBlocks",
  {
    artifactId: text("artifactId")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    tabId: text("tabId").notNull().default("main"),
    blockId: text("blockId").notNull(),
    kind: text("kind").notNull(),
    ordinal: integer("ordinal").notNull(),
    line: integer("line").notNull(),
    endLine: integer("endLine").notNull(),
    hash: text("hash").notNull(),
    seq: integer("seq").notNull(),
    rev: integer("rev").notNull(),
    meta: jsonb("meta"),
    deletedAt: date("deletedAt"),
  },
  (table) => [
    primaryKey({ columns: [table.artifactId, table.tabId, table.blockId] }),
    index("documentBlocks_artifactId_tabId_line_idx").on(table.artifactId, table.tabId, table.line),
    check("documentBlocks_blockId_check", sql`${sql.identifier("blockId")} ~ '^b_[0-9a-f]{8}$'`),
    check("documentBlocks_hash_check", sql`${sql.identifier("hash")} ~ '^[0-9a-f]{16}$'`),
    check("documentBlocks_line_check", sql`${sql.identifier("line")} >= 1`),
    check("documentBlocks_endLine_check", sql`${sql.identifier("endLine")} >= ${sql.identifier("line")}`),
    check("documentBlocks_ordinal_check", sql`${sql.identifier("ordinal")} >= 0`),
    check("documentBlocks_seq_check", sql`${sql.identifier("seq")} >= 0`),
    check("documentBlocks_rev_check", sql`${sql.identifier("rev")} >= 0`),
  ],
);

export const documentSuggestions = pgTable(
  "documentSuggestions",
  {
    id: text("id").primaryKey(),
    artifactId: text("artifactId")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    tabId: text("tabId").notNull().default("main"),
    baseSeq: integer("baseSeq").notNull(),
    baseRev: integer("baseRev").notNull(),
    authorKind: text("authorKind").notNull(),
    authorId: text("authorId").notNull(),
    status: text("status").notNull(),
    asOf: text("asOf").notNull(),
    createdAt: date("createdAt").notNull().defaultNow(),
    decidedAt: date("decidedAt"),
    decidedBy: text("decidedBy"),
  },
  (table) => [
    index("documentSuggestions_artifactId_tabId_status_idx").on(table.artifactId, table.tabId, table.status),
    check("documentSuggestions_id_check", sql`${sql.identifier("id")} ~ '^sg_[0-9a-z]{12}$'`),
    check("documentSuggestions_baseSeq_check", sql`${sql.identifier("baseSeq")} >= 0`),
    check("documentSuggestions_baseRev_check", sql`${sql.identifier("baseRev")} >= 0`),
    check("documentSuggestions_authorKind_check", sql`${sql.identifier("authorKind")} in ('person', 'agent')`),
    check(
      "documentSuggestions_status_check",
      sql`${sql.identifier("status")} in ('open', 'accepted', 'rejected', 'withdrawn')`,
    ),
    check("documentSuggestions_asOf_check", hexSha256("asOf")),
  ],
);

export const documentSuggestionOps = pgTable(
  "documentSuggestionOps",
  {
    suggestionId: text("suggestionId")
      .notNull()
      .references(() => documentSuggestions.id, { onDelete: "cascade" }),
    opIndex: integer("opIndex").notNull(),
    blockId: text("blockId").notNull(),
    ifHash: text("ifHash").notNull(),
    op: jsonb("op").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.suggestionId, table.opIndex] }),
    check("documentSuggestionOps_opIndex_check", sql`${sql.identifier("opIndex")} >= 0`),
    check("documentSuggestionOps_blockId_check", sql`${sql.identifier("blockId")} ~ '^b_[0-9a-f]{8}$'`),
    check("documentSuggestionOps_ifHash_check", sql`${sql.identifier("ifHash")} ~ '^[0-9a-f]{16}$'`),
  ],
);

export const GENERATION_SESSION_STATUSES = ["active", "completed", "cancelled", "failed"] as const;
export const GENERATION_SESSION_ACTIVITIES = ["working", "idle"] as const;
export const GENERATION_SESSION_KINDS = ["markdown", "canvas"] as const;
export const GENERATION_REQUEST_OPERATIONS = ["start", "update"] as const;
export const MAX_GENERATION_IDEMPOTENCY_KEY_CHARS = 200;

export const generationSessions = pgTable(
  "generationSessions",
  {
    id: text("id").primaryKey(),
    artifactId: text("artifactId")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    ownerId: ownerRef("ownerId"),
    tabId: text("tabId").notNull().default("main"),
    kind: text("kind").notNull(),
    status: text("status").notNull().default("active"),
    activity: text("activity").notNull().default("working"),
    currentIntent: jsonb("currentIntent"),
    plan: jsonb("plan").notNull(),
    progressSeq: integer("progressSeq").notNull().default(0),
    shareableSeq: integer("shareableSeq").notNull().default(0),
    shareable: jsonb("shareable").notNull(),
    lastActivityAt: date("lastActivityAt").notNull().defaultNow(),
    createdAt: date("createdAt").notNull().defaultNow(),
    updatedAt: date("updatedAt").notNull().defaultNow(),
    closedAt: date("closedAt"),
  },
  (table) => [
    uniqueIndex("generationSessions_artifactId_tabId_unique").on(table.artifactId, table.tabId),
    index("generationSessions_ownerId_idx").on(table.ownerId),
    index("generationSessions_artifactId_idx").on(table.artifactId),
    check("generationSessions_tabId_check", sql`${sql.identifier("tabId")} ~ '^[a-z0-9][a-z0-9_-]{0,31}$'`),
    check(
      "generationSessions_kind_check",
      sql`${sql.identifier("kind")} in (${sql.raw(GENERATION_SESSION_KINDS.map((kind) => `'${kind}'`).join(", "))})`,
    ),
    check(
      "generationSessions_status_check",
      sql`${sql.identifier("status")} in (${sql.raw(GENERATION_SESSION_STATUSES.map((status) => `'${status}'`).join(", "))})`,
    ),
    check(
      "generationSessions_activity_check",
      sql`${sql.identifier("activity")} in (${sql.raw(GENERATION_SESSION_ACTIVITIES.map((activity) => `'${activity}'`).join(", "))})`,
    ),
    check("generationSessions_progressSeq_check", sql`${sql.identifier("progressSeq")} >= 0`),
    check("generationSessions_shareableSeq_check", sql`${sql.identifier("shareableSeq")} >= 0`),
    check("generationSessions_plan_array_check", sql`jsonb_typeof(${sql.identifier("plan")}) = 'array'`),
    check(
      "generationSessions_currentIntent_object_check",
      sql`${sql.identifier("currentIntent")} is null or jsonb_typeof(${sql.identifier("currentIntent")}) = 'object'`,
    ),
    check("generationSessions_shareable_object_check", sql`jsonb_typeof(${sql.identifier("shareable")}) = 'object'`),
    check(
      "generationSessions_closedAt_check",
      sql`(${sql.identifier("status")} = 'active' and ${sql.identifier("closedAt")} is null) or (${sql.identifier("status")} <> 'active' and ${sql.identifier("closedAt")} is not null)`,
    ),
  ],
);

export const generationRequestKeys = pgTable(
  "generationRequestKeys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: ownerRef("ownerId"),
    operation: text("operation").notNull(),
    key: text("key").notNull(),
    payloadDigest: text("payloadDigest").notNull(),
    artifactId: text("artifactId").references(() => artifacts.id, { onDelete: "cascade" }),
    sessionId: text("sessionId").references(() => generationSessions.id, { onDelete: "cascade" }),
    createdAt: date("createdAt").notNull().defaultNow(),
    completedAt: date("completedAt"),
  },
  (table) => [
    uniqueIndex("generationRequestKeys_ownerId_operation_key_unique").on(table.ownerId, table.operation, table.key),
    index("generationRequestKeys_sessionId_idx").on(table.sessionId),
    index("generationRequestKeys_artifactId_idx").on(table.artifactId),
    check(
      "generationRequestKeys_operation_check",
      sql`${sql.identifier("operation")} in (${sql.raw(GENERATION_REQUEST_OPERATIONS.map((operation) => `'${operation}'`).join(", "))})`,
    ),
    check(
      "generationRequestKeys_key_chars_check",
      sql`char_length(${sql.identifier("key")}) >= 1 and char_length(${sql.identifier("key")}) <= ${sql.raw(String(MAX_GENERATION_IDEMPOTENCY_KEY_CHARS))}`,
    ),
    check("generationRequestKeys_payloadDigest_hex_check", hexSha256("payloadDigest")),
    check(
      "generationRequestKeys_completed_check",
      sql`(${sql.identifier("completedAt")} is null and ${sql.identifier("artifactId")} is null and ${sql.identifier("sessionId")} is null) or (${sql.identifier("completedAt")} is not null and ${sql.identifier("artifactId")} is not null and ${sql.identifier("sessionId")} is not null)`,
    ),
  ],
);

export const GENERATION_BATCH_STATUSES = ["pending", "content_applied", "completed", "rejected"] as const;

export const generationBatches = pgTable(
  "generationBatches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: text("sessionId")
      .notNull()
      .references(() => generationSessions.id, { onDelete: "cascade" }),
    artifactId: text("artifactId")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    tabId: text("tabId").notNull().default("main"),
    kind: text("kind").notNull(),
    key: text("key").notNull(),
    payloadDigest: text("payloadDigest").notNull(),
    status: text("status").notNull().default("pending"),
    contentSeq: integer("contentSeq"),
    result: jsonb("result"),
    failure: jsonb("failure"),
    createdAt: date("createdAt").notNull().defaultNow(),
    updatedAt: date("updatedAt").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("generationBatches_sessionId_key_unique").on(table.sessionId, table.key),
    index("generationBatches_sessionId_idx").on(table.sessionId),
    index("generationBatches_artifactId_idx").on(table.artifactId),
    check("generationBatches_tabId_check", sql`${sql.identifier("tabId")} ~ '^[a-z0-9][a-z0-9_-]{0,31}$'`),
    check(
      "generationBatches_kind_check",
      sql`${sql.identifier("kind")} in (${sql.raw(GENERATION_SESSION_KINDS.map((kind) => `'${kind}'`).join(", "))})`,
    ),
    check(
      "generationBatches_status_check",
      sql`${sql.identifier("status")} in (${sql.raw(GENERATION_BATCH_STATUSES.map((status) => `'${status}'`).join(", "))})`,
    ),
    check(
      "generationBatches_key_chars_check",
      sql`char_length(${sql.identifier("key")}) >= 1 and char_length(${sql.identifier("key")}) <= ${sql.raw(String(MAX_GENERATION_IDEMPOTENCY_KEY_CHARS))}`,
    ),
    check("generationBatches_payloadDigest_hex_check", hexSha256("payloadDigest")),
    check(
      "generationBatches_contentSeq_check",
      sql`${sql.identifier("contentSeq")} is null or ${sql.identifier("contentSeq")} >= 0`,
    ),
    check(
      "generationBatches_result_object_check",
      sql`${sql.identifier("result")} is null or jsonb_typeof(${sql.identifier("result")}) = 'object'`,
    ),
    check(
      "generationBatches_failure_object_check",
      sql`${sql.identifier("failure")} is null or jsonb_typeof(${sql.identifier("failure")}) = 'object'`,
    ),
  ],
);

export const artifactEditAnnouncements = pgTable(
  "artifactEditAnnouncements",
  {
    id: text("id").primaryKey(),
    artifactId: text("artifactId")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    ownerId: ownerRef("ownerId"),
    tabId: text("tabId").notNull().default("main"),
    kind: text("kind").notNull(),
    target: jsonb("target").notNull(),
    createdAt: date("createdAt").notNull().defaultNow(),
    expiresAt: date("expiresAt").notNull(),
  },
  (table) => [
    uniqueIndex("artifactEditAnnouncements_artifactId_tabId_unique").on(table.artifactId, table.tabId),
    index("artifactEditAnnouncements_ownerId_idx").on(table.ownerId),
    index("artifactEditAnnouncements_artifactId_idx").on(table.artifactId),
    check("artifactEditAnnouncements_tabId_check", sql`${sql.identifier("tabId")} ~ '^[a-z0-9][a-z0-9_-]{0,31}$'`),
    check(
      "artifactEditAnnouncements_kind_check",
      sql`${sql.identifier("kind")} in (${sql.raw(GENERATION_SESSION_KINDS.map((kind) => `'${kind}'`).join(", "))})`,
    ),
    check("artifactEditAnnouncements_target_object_check", sql`jsonb_typeof(${sql.identifier("target")}) = 'object'`),
  ],
);

export const documentV2Notifications = pgTable(
  "documentV2Notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    recipientId: ownerRef("recipientId"),
    artifactId: text("artifactId")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    surface: text("surface").notNull(),
    actorId: text("actorId").references(() => user.id, { onDelete: "set null" }),
    actorKind: text("actorKind").notNull(),
    interventionKey: text("interventionKey").notNull(),
    dedupeKey: text("dedupeKey").notNull(),
    target: jsonb("target")
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: date("createdAt").notNull().defaultNow(),
    readAt: date("readAt"),
  },
  (table) => [
    uniqueIndex("documentV2Notifications_recipientId_dedupeKey_unique").on(table.recipientId, table.dedupeKey),
    index("documentV2Notifications_recipientId_createdAt_idx").on(table.recipientId, table.createdAt),
    index("documentV2Notifications_artifactId_idx").on(table.artifactId),
    check(
      "documentV2Notifications_kind_check",
      sql`${sql.identifier("kind")} in (${sql.raw(DOC_V2_NOTIFICATION_KINDS.map((kind) => `'${kind}'`).join(", "))})`,
    ),
    check(
      "documentV2Notifications_surface_check",
      sql`${sql.identifier("surface")} in (${sql.raw(DOC_V2_NOTIFICATION_SURFACES.map((surface) => `'${surface}'`).join(", "))})`,
    ),
    check(
      "documentV2Notifications_actorKind_check",
      sql`${sql.identifier("actorKind")} in (${sql.raw(DOC_V2_NOTIFICATION_ACTOR_KINDS.map((kind) => `'${kind}'`).join(", "))})`,
    ),
    check(
      "documentV2Notifications_interventionKey_check",
      sql`char_length(${sql.identifier("interventionKey")}) >= 1 and char_length(${sql.identifier("interventionKey")}) <= ${sql.raw(String(DOC_V2_NOTIFICATION_INTERVENTION_KEY_MAX_CHARS))}`,
    ),
    check("documentV2Notifications_dedupeKey_hex_check", hexSha256("dedupeKey")),
    check("documentV2Notifications_target_object_check", sql`jsonb_typeof(${sql.identifier("target")}) = 'object'`),
    check(
      "documentV2Notifications_target_ids_check",
      sql`${sql.identifier("target")} ${sql.raw(DOC_V2_NOTIFICATION_TARGET_KEYS.map((key) => `- '${key}'`).join(" "))} = '{}'::jsonb`,
    ),
  ],
);

export const artifactSchema = {
  artifacts,
  artifactRevisions,
  artifactUploads,
  artifactChunks,
  assets,
  artifactAssets,
  artifactShares,
  artifactPublicLinks,
  artifactComments,
  documentOperations,
  documentTabs,
  documentTabTrash,
  documentDrafts,
  documentV2Requests,
  documentV2Versions,
  documentV2ProtectionEvents,
  documentV2Suggestions,
  documentV2SuggestionRequests,
  documentV2Notifications,
  documentConversionMaps,
  documentBlocks,
  documentSuggestions,
  documentSuggestionOps,
  generationSessions,
  generationRequestKeys,
  generationBatches,
  artifactEditAnnouncements,
};
