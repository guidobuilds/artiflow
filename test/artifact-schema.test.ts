import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";

import {
  artifactDetailSchema,
  artifactMetadataSchema,
  artifactSummarySchema,
  type ArtifactMetadata,
} from "@artiflow/contracts/artifacts";

import {
  ARTIFACT_KINDS,
  DOCUMENT_AUTHOR_KINDS,
  DOCUMENT_FORMAT_VERSION,
  DOCUMENT_OPERATION_RESULTS,
  DOCUMENT_SUGGESTION_STATUSES,
  ASSET_CONTENT_TYPES,
  MAX_ARTIFACT_BYTES,
  MAX_ASSET_BYTES,
  MAX_CHUNK_BYTES,
  STAGING_TTL_MINUTES,
  artifactSchema,
} from "../apps/api/src/adapters/postgres/db/artifact-schema.ts";
import { authSchema } from "../apps/api/src/adapters/postgres/db/auth-schema.ts";

const TABLES = [
  "artifacts",
  "artifactRevisions",
  "artifactUploads",
  "artifactChunks",
  "assets",
  "artifactAssets",
  "artifactShares",
  "artifactPublicLinks",
  "artifactComments",
  "documentOperations",
  "documentTabs",
  "documentTabTrash",
  "documentDrafts",
  "documentV2Requests",
  "documentV2Versions",
  "documentV2ProtectionEvents",
  "documentV2Suggestions",
  "documentV2SuggestionRequests",
  "documentV2Notifications",
  "documentConversionMaps",
  "documentBlocks",
  "documentSuggestions",
  "documentSuggestionOps",
  "generationSessions",
  "generationRequestKeys",
  "generationBatches",
  "artifactEditAnnouncements",
];
const tables = artifactSchema as unknown as Record<string, PgTable>;
const drizzleDir = new URL("../drizzle/", import.meta.url);
const migrationName = readdirSync(drizzleDir).filter((name) => /^0002_.*\.sql$/.test(name));
const sql = readFileSync(new URL(migrationName[0] as string, drizzleDir), "utf8");

const columnsOf = (name: string) =>
  new Map(getTableConfig(tables[name] as PgTable).columns.map((column) => [column.name, column]));
const indexNames = (name: string) =>
  getTableConfig(tables[name] as PgTable).indexes.map((declared) => ({
    name: declared.config.name,
    unique: Boolean(declared.config.unique),
    columns: declared.config.columns.map((column) => String((column as { name: string }).name)),
  }));
const checkNames = (name: string) =>
  getTableConfig(tables[name] as PgTable).checks.map((constraint) => constraint.name);
const statementsOf = (migration: string) =>
  migration
    .split("--> statement-breakpoint")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

test("the artifact tables expose exactly the approved columns", () => {
  assert.deepEqual(Object.keys(artifactSchema).sort(), [...TABLES].sort());
  const expected: Record<string, [string, boolean][]> = {
    artifacts: [
      ["id", true],
      ["ownerId", true],
      ["title", false],
      ["currentRevisionId", false],
      ["observedSizeBytes", false],
      ["publishedSeq", true],
      ["kind", true],
      ["deletedAt", false],
      ["createdAt", true],
      ["updatedAt", true],
    ],
    artifactRevisions: [
      ["id", true],
      ["artifactId", true],
      ["tabId", true],
      ["revision", true],
      ["formatVersion", true],
      ["seqFrom", true],
      ["seqTo", true],
      ["sizeBytes", true],
      ["sha256", true],
      ["storageKey", true],
      ["blockIndex", false],
      ["createdAt", true],
    ],
    artifactUploads: [
      ["id", true],
      ["ownerId", true],
      ["declaredSizeBytes", true],
      ["declaredSha256", true],
      ["expiresAt", true],
      ["status", true],
      ["createdAt", true],
    ],
    artifactChunks: [
      ["id", true],
      ["uploadId", true],
      ["chunkIndex", true],
      ["sizeBytes", true],
      ["sha256", true],
      ["createdAt", true],
    ],
    assets: [
      ["sha256", true],
      ["sizeBytes", true],
      ["contentType", true],
      ["storageKey", true],
      ["createdAt", true],
    ],
    artifactAssets: [
      ["artifactId", true],
      ["assetSha256", true],
      ["firstSeenAt", true],
    ],
    artifactShares: [
      ["id", true],
      ["artifactId", true],
      ["sharedWithUserId", true],
      ["grantedByUserId", true],
      ["role", true],
      ["createdAt", true],
    ],
    artifactPublicLinks: [
      ["id", true],
      ["artifactId", true],
      ["tokenHash", true],
      ["revokedAt", false],
      ["rotatedFromId", false],
      ["name", false],
      ["showComments", true],
      ["pinnedRevisionId", false],
      ["tabs", false],
      ["pinnedRevisions", false],
      ["pinnedTitle", false],
      ["downloads", true],
      ["showGeneration", true],
      ["createdAt", true],
    ],
    artifactComments: [
      ["id", true],
      ["artifactId", true],
      ["authorId", true],
      ["parentId", false],
      ["anchor", false],
      ["tabId", false],
      ["revisionId", false],
      ["resolvedBy", false],
      ["assigneeId", false],
      ["body", true],
      ["mentions", true],
      ["reactions", true],
      ["readBy", true],
      ["editedAt", false],
      ["resolvedAt", false],
      ["createdAt", true],
      ["updatedAt", true],
    ],
    documentOperations: [
      ["id", true],
      ["artifactId", true],
      ["tabId", true],
      ["seq", true],
      ["baseSeq", true],
      ["authorKind", true],
      ["authorId", true],
      ["ops", true],
      ["payloadDigest", false],
      ["result", true],
      ["idempotencyKey", true],
      ["surface", false],
      ["transactionId", false],
      ["sessionId", false],
      ["incarnation", false],
      ["createdAt", true],
    ],
    documentDrafts: [
      ["artifactId", true],
      ["tabId", true],
      ["seq", true],
      ["formatVersion", true],
      ["state", true],
      ["anchors", true],
      ["anchorMap", true],
      ["protectedNodes", true],
      ["provenance", true],
      ["updatedByUserId", false],
      ["updatedAt", true],
    ],
    documentV2Requests: [
      ["requestKey", true],
      ["artifactId", true],
      ["requestDigest", true],
      ["authorId", true],
      ["authorKind", true],
      ["surface", true],
      ["sessionId", true],
      ["incarnation", true],
      ["transactionIds", true],
      ["result", true],
      ["createdAt", true],
    ],
    documentV2Versions: [
      ["id", true],
      ["versionId", true],
      ["artifactId", true],
      ["kind", true],
      ["action", true],
      ["name", false],
      ["tabId", true],
      ["seq", true],
      ["state", true],
      ["anchors", true],
      ["anchorMap", true],
      ["authorId", true],
      ["authorKind", true],
      ["surface", true],
      ["sessionId", true],
      ["incarnation", true],
      ["restoredFromVersionId", false],
      ["createdAt", true],
    ],
    documentV2ProtectionEvents: [
      ["id", true],
      ["artifactId", true],
      ["tabId", true],
      ["nodeId", true],
      ["action", true],
      ["authorId", true],
      ["authorKind", true],
      ["surface", true],
      ["sessionId", true],
      ["incarnation", true],
      ["createdAt", true],
    ],
    documentV2Suggestions: [
      ["id", true],
      ["artifactId", true],
      ["tabId", true],
      ["status", true],
      ["authorId", true],
      ["authorKind", true],
      ["surface", true],
      ["sessionId", true],
      ["incarnation", true],
      ["baseSeq", true],
      ["baseDigest", true],
      ["category", true],
      ["intervention", false],
      ["members", true],
      ["operations", true],
      ["original", true],
      ["proposed", true],
      ["sectionNodeId", false],
      ["anchorNodeId", false],
      ["asOf", true],
      ["createdAt", true],
      ["decidedAt", false],
      ["decidedBy", false],
      ["decidedKind", false],
      ["decidedSurface", false],
      ["decidedSessionId", false],
      ["decidedIncarnation", false],
    ],
    documentV2SuggestionRequests: [
      ["requestKey", true],
      ["artifactId", true],
      ["requestDigest", true],
      ["verdict", true],
      ["suggestionIds", true],
      ["authorId", true],
      ["authorKind", true],
      ["surface", true],
      ["sessionId", true],
      ["incarnation", true],
      ["result", true],
      ["createdAt", true],
    ],
    documentConversionMaps: [
      ["artifactId", true],
      ["formatVersion", true],
      ["kind", true],
      ["schemaVersion", true],
      ["map", true],
      ["createdAt", true],
      ["updatedAt", true],
    ],
    documentTabs: [
      ["artifactId", true],
      ["tabId", true],
      ["name", true],
      ["position", true],
      ["publishedSeq", true],
      ["currentRevisionId", false],
      ["createdAt", true],
    ],
    documentTabTrash: [
      ["id", true],
      ["artifactId", true],
      ["tabId", true],
      ["name", true],
      ["position", true],
      ["formatVersion", true],
      ["seq", true],
      ["state", true],
      ["anchors", true],
      ["anchorMap", true],
      ["protectedNodes", true],
      ["deletedAt", true],
      ["deletedByUserId", false],
    ],
    documentBlocks: [
      ["artifactId", true],
      ["tabId", true],
      ["blockId", true],
      ["kind", true],
      ["ordinal", true],
      ["line", true],
      ["endLine", true],
      ["hash", true],
      ["seq", true],
      ["rev", true],
      ["meta", false],
      ["deletedAt", false],
    ],
    documentSuggestions: [
      ["id", true],
      ["artifactId", true],
      ["tabId", true],
      ["baseSeq", true],
      ["baseRev", true],
      ["authorKind", true],
      ["authorId", true],
      ["status", true],
      ["asOf", true],
      ["createdAt", true],
      ["decidedAt", false],
      ["decidedBy", false],
    ],
    documentSuggestionOps: [
      ["suggestionId", true],
      ["opIndex", true],
      ["blockId", true],
      ["ifHash", true],
      ["op", true],
    ],
    generationSessions: [
      ["id", true],
      ["artifactId", true],
      ["ownerId", true],
      ["tabId", true],
      ["kind", true],
      ["status", true],
      ["activity", true],
      ["currentIntent", false],
      ["plan", true],
      ["progressSeq", true],
      ["shareableSeq", true],
      ["shareable", true],
      ["lastActivityAt", true],
      ["createdAt", true],
      ["updatedAt", true],
      ["closedAt", false],
    ],
    generationRequestKeys: [
      ["id", true],
      ["ownerId", true],
      ["operation", true],
      ["key", true],
      ["payloadDigest", true],
      ["artifactId", false],
      ["sessionId", false],
      ["createdAt", true],
      ["completedAt", false],
    ],
    generationBatches: [
      ["id", true],
      ["sessionId", true],
      ["artifactId", true],
      ["tabId", true],
      ["kind", true],
      ["key", true],
      ["payloadDigest", true],
      ["status", true],
      ["contentSeq", false],
      ["result", false],
      ["failure", false],
      ["createdAt", true],
      ["updatedAt", true],
    ],
    artifactEditAnnouncements: [
      ["id", true],
      ["artifactId", true],
      ["ownerId", true],
      ["tabId", true],
      ["kind", true],
      ["target", true],
      ["createdAt", true],
      ["expiresAt", true],
    ],
  };
  const primaryKeys: Record<string, string | null> = {
    documentTabs: null,
    documentV2Requests: "requestKey",
    documentV2SuggestionRequests: "requestKey",
    documentConversionMaps: "artifactId",
    documentDrafts: null,
    assets: "sha256",
    artifactAssets: null,
    documentBlocks: null,
    documentSuggestionOps: null,
  };
  for (const [name, wanted] of Object.entries(expected)) {
    assert.equal(getTableConfig(tables[name] as PgTable).name, name);
    const columns = columnsOf(name);
    assert.deepEqual([...columns.keys()].sort(), wanted.map(([column]) => column).sort(), `${name} columns`);
    for (const [column, notNull] of wanted)
      assert.equal(columns.get(column)?.notNull, notNull, `${name}.${column} nullability`);
    const primary = name in primaryKeys ? primaryKeys[name] : "id";
    if (typeof primary === "string")
      assert.equal(columns.get(primary)?.primary, true, `${name}.${primary} primary key`);
  }
  assert.deepEqual(
    getTableConfig(tables["artifactAssets"] as PgTable).primaryKeys.map((key) => ({
      name: key.getName(),
      columns: key.columns.map((column) => column.name),
    })),
    [{ name: "artifactAssets_artifactId_assetSha256_pk", columns: ["artifactId", "assetSha256"] }],
    "one reference row per artifact and asset pair",
  );
  const defaulted: [string, string, boolean, unknown][] = [
    ["artifacts", "publishedSeq", true, 0],
    ["artifactRevisions", "tabId", true, "main"],
    ["artifactRevisions", "formatVersion", true, 1],
    ["artifactRevisions", "seqFrom", true, 0],
    ["artifactRevisions", "seqTo", true, 0],
    ["documentTabs", "publishedSeq", true, 0],
    ["documentOperations", "tabId", true, "main"],
    ["documentDrafts", "tabId", true, "main"],
    ["documentDrafts", "seq", true, 0],
    ["documentDrafts", "formatVersion", true, 1],
    ["documentBlocks", "tabId", true, "main"],
    ["documentSuggestions", "tabId", true, "main"],
  ];
  for (const [name, column, hasDefault, value] of defaulted) {
    const entry = columnsOf(name).get(column);
    assert.equal(entry?.hasDefault, hasDefault, `${name}.${column} default`);
    assert.equal(entry?.default, value, `${name}.${column} default value`);
  }
});

test("owner, artifact and upload references cascade to their parents", () => {
  const expected: Record<string, [string, string, string]> = {
    artifacts: ["ownerId", "user", "id"],
    artifactUploads: ["ownerId", "user", "id"],
    artifactRevisions: ["artifactId", "artifacts", "id"],
    artifactChunks: ["uploadId", "artifactUploads", "id"],
    artifactAssets: ["artifactId", "artifacts", "id"],
    documentOperations: ["artifactId", "artifacts", "id"],
    documentTabs: ["artifactId", "artifacts", "id"],
    documentTabTrash: ["artifactId", "artifacts", "id"],
    documentDrafts: ["artifactId", "artifacts", "id"],
    documentV2Requests: ["artifactId", "artifacts", "id"],
    documentV2Versions: ["artifactId", "artifacts", "id"],
    documentV2ProtectionEvents: ["artifactId", "artifacts", "id"],
    documentConversionMaps: ["artifactId", "artifacts", "id"],
    documentBlocks: ["artifactId", "artifacts", "id"],
    documentSuggestions: ["artifactId", "artifacts", "id"],
    documentSuggestionOps: ["suggestionId", "documentSuggestions", "id"],
  };
  for (const [name, [column, target, targetColumn]] of Object.entries(expected)) {
    const foreign = getTableConfig(tables[name] as PgTable).foreignKeys.find((key) =>
      key.reference().columns.some((referenced) => referenced.name === column),
    );
    assert.ok(foreign, `${name}.${column} foreign key`);
    const reference = foreign.reference();
    assert.equal(getTableConfig(reference.foreignTable).name, target);
    assert.deepEqual(
      reference.foreignColumns.map((referenced) => referenced.name),
      [targetColumn],
    );
    assert.equal(foreign.onDelete, "cascade", `${name}.${column} on delete cascade`);
  }
});

test("revision pins and chunk idempotency are enforced by unique keys", () => {
  const revision = indexNames("artifactRevisions");
  assert.deepEqual(
    revision.map((entry) => [entry.name, entry.unique, entry.columns]),
    [
      ["artifactRevisions_artifactId_tabId_revision_unique", true, ["artifactId", "tabId", "revision"]],
      ["artifactRevisions_storageKey_idx", false, ["storageKey"]],
    ],
  );
  assert.deepEqual(indexNames("artifactChunks"), [
    { name: "artifactChunks_uploadId_idx", unique: false, columns: ["uploadId"] },
    { name: "artifactChunks_uploadId_chunkIndex_unique", unique: true, columns: ["uploadId", "chunkIndex"] },
  ]);
  assert.deepEqual(indexNames("artifactUploads"), [
    { name: "artifactUploads_expiresAt_idx", unique: false, columns: ["expiresAt"] },
    { name: "artifactUploads_ownerId_idx", unique: false, columns: ["ownerId"] },
  ]);
  assert.equal(columnsOf("artifactRevisions").get("storageKey")?.isUnique, false, "storageKey not unique");
});

test("the operation log keeps one row per applied sequence and one row per idempotency key", () => {
  assert.deepEqual(indexNames("documentOperations"), [
    { name: "documentOperations_artifactId_tabId_seq_unique", unique: true, columns: ["artifactId", "tabId", "seq"] },
    { name: "documentOperations_idempotencyKey_unique", unique: true, columns: ["idempotencyKey"] },
  ]);
  assert.deepEqual(indexNames("documentDrafts"), [], "one draft per artifact and tab needs no secondary index");
  assert.deepEqual(
    getTableConfig(tables.documentDrafts as PgTable).primaryKeys.map((key) => ({
      name: key.getName(),
      columns: key.columns.map((column) => column.name),
    })),
    [{ name: "documentDrafts_artifactId_tabId_pk", columns: ["artifactId", "tabId"] }],
    "the draft is keyed by artifact and tab",
  );
});

test("size caps, digest and status checks are declared and reach the migration", () => {
  assert.equal(MAX_ARTIFACT_BYTES, 16_777_216, "approved 16 MiB decoded HTML cap");
  assert.equal(MAX_CHUNK_BYTES, 1_048_576, "1 MiB chunk cap");
  assert.equal(STAGING_TTL_MINUTES, 60, "60 minute staging TTL");
  assert.deepEqual(checkNames("artifactRevisions"), [
    "artifactRevisions_sizeBytes_cap_check",
    "artifactRevisions_sha256_hex_check",
    "artifactRevisions_formatVersion_check",
    "artifactRevisions_formatVersion_allowlist_check",
    "artifactRevisions_seqRange_check",
  ]);
  assert.deepEqual(checkNames("artifactUploads"), [
    "artifactUploads_status_check",
    "artifactUploads_declaredSha256_hex_check",
  ]);
  assert.deepEqual(checkNames("artifactChunks"), [
    "artifactChunks_sizeBytes_cap_check",
    "artifactChunks_sha256_hex_check",
  ]);
  const checks = [
    `CONSTRAINT "artifactRevisions_sizeBytes_cap_check" CHECK ("sizeBytes" <= ${MAX_ARTIFACT_BYTES})`,
    `CONSTRAINT "artifactChunks_sizeBytes_cap_check" CHECK ("sizeBytes" <= ${MAX_CHUNK_BYTES})`,
    `CONSTRAINT "artifactUploads_status_check" CHECK ("status" in ('open', 'complete', 'aborted'))`,
  ];
  for (const clause of checks) assert.ok(sql.includes(clause), clause);
  assert.equal(sql.match(/~\s*'\^\[0-9a-f\]\{64\}\$'/g)?.length, 3, "hex digest checks");
  assert.ok(sql.includes(`"status" text DEFAULT 'open' NOT NULL`), "uploads default to open");
  const status = columnsOf("artifactUploads").get("status");
  assert.equal(status?.default, "open");
  assert.equal(status?.hasDefault, true);
});

test("the document tables carry their sequence, author and result checks", () => {
  assert.deepEqual(checkNames("documentOperations"), [
    "documentOperations_seq_check",
    "documentOperations_baseSeq_check",
    "documentOperations_authorKind_check",
    "documentOperations_result_check",
    "documentOperations_ops_log_check",
    "documentOperations_doc_v2_provenance_check",
    "documentOperations_surface_check",
    "documentOperations_transactionId_check",
    "documentOperations_sessionId_check",
    "documentOperations_incarnation_check",
  ]);
  assert.deepEqual(checkNames("documentDrafts"), [
    "documentDrafts_seq_check",
    "documentDrafts_formatVersion_check",
    "documentDrafts_formatVersion_allowlist_check",
    "documentDrafts_kind_doc_check",
    "documentDrafts_anchors_array_check",
    "documentDrafts_anchorMap_object_check",
    "documentDrafts_protectedNodes_array_check",
    "documentDrafts_provenance_object_check",
  ]);
  assert.deepEqual(checkNames("documentV2Requests"), [
    "documentV2Requests_requestKey_check",
    "documentV2Requests_requestDigest_hex_check",
    "documentV2Requests_authorKind_check",
    "documentV2Requests_surface_check",
    "documentV2Requests_sessionId_check",
    "documentV2Requests_incarnation_check",
    "documentV2Requests_transactionIds_array_check",
    "documentV2Requests_result_object_check",
  ]);
  assert.deepEqual(checkNames("documentV2Versions"), [
    "documentV2Versions_kind_check",
    "documentV2Versions_action_check",
    "documentV2Versions_name_check",
    "documentV2Versions_tabId_check",
    "documentV2Versions_seq_check",
    "documentV2Versions_state_doc_check",
    "documentV2Versions_anchors_array_check",
    "documentV2Versions_anchorMap_object_check",
    "documentV2Versions_authorKind_check",
    "documentV2Versions_surface_check",
    "documentV2Versions_sessionId_check",
    "documentV2Versions_incarnation_check",
    "documentV2Versions_restoredFrom_check",
  ]);
  assert.deepEqual(checkNames("documentV2ProtectionEvents"), [
    "documentV2ProtectionEvents_tabId_check",
    "documentV2ProtectionEvents_nodeId_check",
    "documentV2ProtectionEvents_action_check",
    "documentV2ProtectionEvents_authorKind_check",
    "documentV2ProtectionEvents_surface_check",
    "documentV2ProtectionEvents_sessionId_check",
    "documentV2ProtectionEvents_incarnation_check",
  ]);
  assert.deepEqual(checkNames("documentConversionMaps"), [
    "documentConversionMaps_formatVersion_check",
    "documentConversionMaps_kind_check",
    "documentConversionMaps_schemaVersion_check",
    "documentConversionMaps_map_object_check",
    "documentConversionMaps_map_envelope_check",
    "documentConversionMaps_map_artifactId_check",
    "documentConversionMaps_map_tabs_object_check",
  ]);
  assert.equal(columnsOf("documentDrafts").get("anchors")?.hasDefault, true, "draft anchors default");
  assert.equal(columnsOf("documentDrafts").get("anchorMap")?.hasDefault, true, "draft anchorMap default");
  assert.equal(columnsOf("documentDrafts").get("protectedNodes")?.hasDefault, true, "draft protectedNodes default");
  assert.equal(columnsOf("documentDrafts").get("provenance")?.hasDefault, true, "draft provenance default");
  assert.deepEqual([...DOCUMENT_AUTHOR_KINDS], ["person", "agent"]);
  assert.deepEqual([...DOCUMENT_OPERATION_RESULTS], ["applied", "rejected"]);
  assert.equal(DOCUMENT_FORMAT_VERSION, 1);
  const sql0020 = readFileSync(new URL("0020_flaky_night_thrasher.sql", drizzleDir), "utf8");
  const clauses = [
    `CONSTRAINT "documentOperations_seq_check" CHECK ("seq" >= 0)`,
    `CONSTRAINT "documentOperations_baseSeq_check" CHECK ("baseSeq" >= 0)`,
    `CONSTRAINT "documentOperations_authorKind_check" CHECK ("authorKind" in ('person', 'agent'))`,
    `CONSTRAINT "documentOperations_result_check" CHECK ("result" in ('applied', 'rejected'))`,
    `CONSTRAINT "documentDrafts_seq_check" CHECK ("seq" >= 0)`,
    `CONSTRAINT "documentDrafts_formatVersion_check" CHECK ("formatVersion" >= 1)`,
  ];
  for (const clause of clauses) assert.ok(sql0020.includes(clause), clause);
});

test("the asset references cascade from the artifact and from the asset side", () => {
  const artifactSide = getTableConfig(tables["artifactAssets"] as PgTable).foreignKeys.find((key) =>
    key.reference().columns.some((column) => column.name === "assetSha256"),
  );
  assert.ok(artifactSide, "artifactAssets.assetSha256 foreign key");
  const reference = artifactSide.reference();
  assert.equal(getTableConfig(reference.foreignTable).name, "assets");
  assert.deepEqual(
    reference.foreignColumns.map((column) => column.name),
    ["sha256"],
  );
  assert.equal(artifactSide.onDelete, "cascade", "dropping an asset drops its references");
  assert.deepEqual(indexNames("artifactAssets"), [
    { name: "artifactAssets_assetSha256_idx", unique: false, columns: ["assetSha256"] },
  ]);
  assert.deepEqual(checkNames("assets"), [
    "assets_sizeBytes_cap_check",
    "assets_sha256_hex_check",
    "assets_contentType_check",
  ]);
  assert.deepEqual([...ASSET_CONTENT_TYPES], ["image/png", "image/jpeg", "image/webp", "image/gif"]);
  assert.equal(MAX_ASSET_BYTES, 2_097_152);
  assert.ok(MAX_ASSET_BYTES < MAX_ARTIFACT_BYTES, "an asset cap stays below the artifact cap");
});

test("the 0020 migration only adds the asset tables, their keys and their index", () => {
  const sql0020 = readFileSync(new URL("0020_flaky_night_thrasher.sql", drizzleDir), "utf8");
  const assetStatements = statementsOf(sql0020).filter((statement) => /"(assets|artifactAssets)"/.test(statement));
  assert.deepEqual(assetStatements, [
    `CREATE TABLE "artifactAssets" (
	"artifactId" text NOT NULL,
	"assetSha256" text NOT NULL,
	"firstSeenAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artifactAssets_artifactId_assetSha256_pk" PRIMARY KEY("artifactId","assetSha256")
);`,
    `CREATE TABLE "assets" (
	"sha256" text PRIMARY KEY NOT NULL,
	"sizeBytes" integer NOT NULL,
	"contentType" text NOT NULL,
	"storageKey" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assets_sizeBytes_cap_check" CHECK ("sizeBytes" <= ${MAX_ASSET_BYTES}),
	CONSTRAINT "assets_sha256_hex_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "assets_contentType_check" CHECK ("contentType" in ('image/png', 'image/jpeg', 'image/webp', 'image/gif'))
);`,
    `ALTER TABLE "artifactAssets" ADD CONSTRAINT "artifactAssets_artifactId_artifacts_id_fk" FOREIGN KEY ("artifactId") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;`,
    `ALTER TABLE "artifactAssets" ADD CONSTRAINT "artifactAssets_assetSha256_assets_sha256_fk" FOREIGN KEY ("assetSha256") REFERENCES "public"."assets"("sha256") ON DELETE cascade ON UPDATE no action;`,
    `CREATE INDEX "artifactAssets_assetSha256_idx" ON "artifactAssets" USING btree ("assetSha256");`,
  ]);
  for (const statement of assetStatements) {
    assert.match(statement, /^(CREATE TABLE|CREATE INDEX|ALTER TABLE "artifactAssets" ADD CONSTRAINT)/, statement);
    assert.equal(/^(DROP|DELETE|UPDATE|INSERT|TRUNCATE)\b/i.test(statement), false, "additive only");
  }
  assert.equal(sql0020.includes('CREATE TABLE "artifacts"'), false, "no existing table is redefined");
  for (const existing of ["artifacts", "artifactRevisions", "artifactUploads", "artifactChunks"])
    assert.equal(sql0020.includes(`CREATE TABLE "${existing}"`), false, `does not redefine ${existing}`);
  const snapshot = JSON.parse(readFileSync(new URL("meta/0020_snapshot.json", drizzleDir), "utf8")) as {
    prevId: string;
    tables: Record<string, { columns: Record<string, unknown>; checkConstraints: Record<string, { value: string }> }>;
  };
  const previous = JSON.parse(readFileSync(new URL("meta/0019_snapshot.json", drizzleDir), "utf8")) as { id: string };
  assert.equal(snapshot.prevId, previous.id, "the snapshot chains onto the previous one");
  assert.deepEqual(Object.keys(snapshot.tables["public.assets"]?.columns ?? {}), [
    "sha256",
    "sizeBytes",
    "contentType",
    "storageKey",
    "createdAt",
  ]);
  assert.deepEqual(Object.keys(snapshot.tables["public.artifactAssets"]?.columns ?? {}), [
    "artifactId",
    "assetSha256",
    "firstSeenAt",
  ]);
  const stored = [
    ...(snapshot.tables["public.assets"]?.checkConstraints["assets_contentType_check"]?.value ?? "").matchAll(
      /'([^']+)'/g,
    ),
  ].map((match) => match[1]);
  assert.deepEqual(stored, [...ASSET_CONTENT_TYPES], "the snapshot check and the accepted types agree");
});

test("the 0002 migration only adds the four new artifact tables", () => {
  assert.equal(migrationName.length, 1, "exactly one 0002 migration");
  assert.equal(migrationName[0], "0002_brief_kabuki.sql");
  const journal = readFileSync(new URL("meta/_journal.json", drizzleDir), "utf8");
  assert.ok(journal.includes(`"idx": 2`) && journal.includes(`"tag": "0002_brief_kabuki"`));
  assert.equal(journal.includes(`"idx": 3`), true, "I3f adds the third migration");
  const statements = sql.split("--> statement-breakpoint").map((part) => part.trim());
  assert.equal(statements.length, 4 + 4 + 4, "four tables, four foreign keys, four indexes");
  for (const statement of statements) {
    assert.match(
      statement,
      /^CREATE (TABLE|(UNIQUE )?INDEX) "artifact|^ALTER TABLE "artifact\w+" ADD CONSTRAINT /,
      statement.slice(0, 80),
    );
    assert.equal(/^(DROP|DELETE|UPDATE|INSERT|TRUNCATE)\b/i.test(statement), false, "no destructive or DML statement");
  }
  for (const name of ["account", "session", "user", "verification", "oauthClient", "jwks"]) {
    assert.equal(sql.includes(`"${name}" (`) || sql.includes(`"."${name}" (`), false, `does not redefine ${name}`);
  }
});

test("artifacts stay out of the auth aggregate Better Auth receives", () => {
  assert.deepEqual(
    TABLES.filter((name) => name in authSchema),
    [],
    "the auth adapter must not see product tables",
  );
});

test("the 0003 migration only adds the two ownerId listing indexes", () => {
  const additions = readdirSync(drizzleDir).filter((name) => /^0003_.*\.sql$/.test(name));
  assert.deepEqual(additions, ["0003_wild_reavers.sql"], "exactly one 0003 migration");
  const sql0003 = readFileSync(new URL("0003_wild_reavers.sql", drizzleDir), "utf8");
  const statements = sql0003.split("--> statement-breakpoint").map((part) => part.trim());
  assert.deepEqual(statements, [
    `CREATE INDEX "artifactUploads_ownerId_idx" ON "artifactUploads" USING btree ("ownerId");`,
    `CREATE INDEX "artifacts_ownerId_idx" ON "artifacts" USING btree ("ownerId");`,
  ]);
  assert.equal(/^(DROP|DELETE|UPDATE|INSERT|TRUNCATE|ALTER)\b/i.test(sql0003), false, "additive indexes only");
  assert.deepEqual(indexNames("artifacts"), [{ name: "artifacts_ownerId_idx", unique: false, columns: ["ownerId"] }]);
});

test("the 0004 migration adds the commit pointer, its foreign key and the observed size cap", () => {
  assert.deepEqual(
    readdirSync(drizzleDir).filter((name) => /^0004_.*\.sql$/.test(name)),
    ["0004_dry_inertia.sql"],
  );
  const sql0004 = readFileSync(new URL("0004_dry_inertia.sql", drizzleDir), "utf8");
  const statements = sql0004.split("--> statement-breakpoint").map((part) => part.trim());
  assert.deepEqual(statements, [
    `ALTER TABLE "artifacts" ADD COLUMN "currentRevisionId" text;`,
    `ALTER TABLE "artifacts" ADD COLUMN "observedSizeBytes" integer;`,
    `ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_currentRevisionId_artifactRevisions_id_fk" FOREIGN KEY ("currentRevisionId") REFERENCES "public"."artifactRevisions"("id") ON DELETE set null ON UPDATE no action;`,
    `ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_observedSizeBytes_cap_check" CHECK ("observedSizeBytes" <= ${MAX_ARTIFACT_BYTES});`,
  ]);
  assert.equal(
    /^(DROP|DELETE|UPDATE|INSERT|TRUNCATE)\b/i.test(sql0004),
    false,
    "additive columns and constraints only",
  );
  const columns = columnsOf("artifacts");
  assert.deepEqual(
    [columns.get("currentRevisionId")?.notNull, columns.get("observedSizeBytes")?.notNull],
    [false, false],
  );
  assert.deepEqual(checkNames("artifacts"), [
    "artifacts_observedSizeBytes_cap_check",
    "artifacts_kind_check",
    "artifacts_publishedSeq_check",
  ]);
});

test("the 0005 migration lets revisions and artifacts share content-addressed bytes", () => {
  assert.deepEqual(
    readdirSync(drizzleDir).filter((name) => /^0005_.*\.sql$/.test(name)),
    ["0005_rainy_stryfe.sql"],
  );
  const sql0005 = readFileSync(new URL("0005_rainy_stryfe.sql", drizzleDir), "utf8");
  assert.equal(
    sql.includes(`CONSTRAINT "artifactRevisions_storageKey_unique" UNIQUE("storageKey")`),
    true,
    "0002 added it",
  );
  assert.deepEqual(
    sql0005.split("--> statement-breakpoint").map((part) => part.trim()),
    [
      `ALTER TABLE "artifactRevisions" DROP CONSTRAINT "artifactRevisions_storageKey_unique";`,
      `CREATE INDEX "artifactRevisions_storageKey_idx" ON "artifactRevisions" USING btree ("storageKey");`,
    ],
  );
  assert.equal(
    /^(DROP TABLE|DELETE|UPDATE|INSERT|TRUNCATE)/i.test(sql0005),
    false,
    "constraint change only, no table or data change",
  );
  const journal = readFileSync(new URL("meta/_journal.json", drizzleDir), "utf8");
  assert.ok(journal.includes(`"idx": 5`) && journal.includes(`"tag": "0005_rainy_stryfe"`), "journal records idx 5");
  assert.equal(journal.includes(`"idx": 6`), true, "I5a adds the sixth migration");
});

const METADATA_FIELDS = ["artifactId", "kind", "revisionId", "revisionNumber", "sha256", "sizeBytes"];
const metadata = {
  artifactId: "5c9f0a2e-1b7d-4a3e-9f00-1c2d3e4f5a6b",
  revisionId: "0b1c2d3e-4f50-4612-8a9b-0c1d2e3f4a5b",
  revisionNumber: 3,
  kind: "markdown",
  sha256: "a".repeat(64),
  sizeBytes: 1234,
} satisfies ArtifactMetadata;

test("the metadata projection exposes exactly the approved fields", () => {
  const parsed = artifactMetadataSchema.parse(metadata);
  assert.deepEqual(Object.keys(parsed).sort(), METADATA_FIELDS);
  assert.deepEqual(parsed, metadata);
  assert.equal("contentBase64" in parsed, false);
  assert.deepEqual(
    Object.keys(artifactMetadataSchema.parse({ ...metadata, contentBase64: "PGgxPg==" })).sort(),
    METADATA_FIELDS,
  );
});

test("the metadata projection requires non-empty ids, a digest and a size", () => {
  const rejected: [string, Record<string, unknown>][] = [
    ["empty artifactId", { ...metadata, artifactId: "" }],
    ["empty revisionId", { ...metadata, revisionId: "" }],
    ["missing artifactId", { ...metadata, artifactId: undefined }],
    ["missing revisionId", { ...metadata, revisionId: undefined }],
    ["missing sha256", { ...metadata, sha256: undefined }],
    ["missing sizeBytes", { ...metadata, sizeBytes: undefined }],
  ];
  for (const [label, candidate] of rejected)
    assert.equal(artifactMetadataSchema.safeParse(candidate).success, false, label);
});

test("the metadata projection orders by a positive integer revisionNumber, never revisionId", () => {
  for (const revisionNumber of [0, -1, 1.5, "3", null])
    assert.equal(
      artifactMetadataSchema.safeParse({ ...metadata, revisionNumber }).success,
      false,
      `revisionNumber ${String(revisionNumber)}`,
    );
  for (const revisionId of [metadata.revisionId, "1", "zzz"])
    assert.equal(artifactMetadataSchema.safeParse({ ...metadata, revisionId }).success, true, revisionId);
  assert.equal(artifactMetadataSchema.parse({ ...metadata, revisionNumber: 1 }).revisionNumber, 1);
});

test("the metadata projection keeps the closed artifact kind, unknown included", () => {
  for (const kind of ["html", "markdown", "unknown"])
    assert.equal(artifactMetadataSchema.parse({ ...metadata, kind }).kind, kind);
  assert.equal(artifactMetadataSchema.safeParse({ ...metadata, kind: "text" }).success, false);
  assert.equal(artifactMetadataSchema.safeParse({ ...metadata, kind: undefined }).success, false);
});

test("the existing read schemas keep their legacy shapes next to the projection", () => {
  const summary = {
    id: metadata.artifactId,
    title: null,
    kind: "markdown",
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-02T00:00:00.000Z",
    observedSizeBytes: 1234,
    revisionCount: 3,
    currentRevisionId: metadata.revisionId,
    sha256: metadata.sha256,
  };
  assert.deepEqual(artifactSummarySchema.parse(summary), summary);
  assert.equal(artifactSummarySchema.safeParse(metadata).success, false, "summary is not the projection");
  assert.equal(artifactDetailSchema.safeParse(metadata).success, false, "detail reads by id, not artifactId");
});

test("the 0020 migration adds the operation log, the draft, the asset tables and the snapshot columns", () => {
  assert.deepEqual(
    readdirSync(drizzleDir).filter((name) => /^0020_.*\.sql$/.test(name)),
    ["0020_flaky_night_thrasher.sql"],
  );
  const sql0020 = readFileSync(new URL("0020_flaky_night_thrasher.sql", drizzleDir), "utf8");
  assert.deepEqual(statementsOf(sql0020), [
    `CREATE TABLE "artifactAssets" (
	"artifactId" text NOT NULL,
	"assetSha256" text NOT NULL,
	"firstSeenAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artifactAssets_artifactId_assetSha256_pk" PRIMARY KEY("artifactId","assetSha256")
);`,
    `CREATE TABLE "assets" (
	"sha256" text PRIMARY KEY NOT NULL,
	"sizeBytes" integer NOT NULL,
	"contentType" text NOT NULL,
	"storageKey" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assets_sizeBytes_cap_check" CHECK ("sizeBytes" <= ${MAX_ASSET_BYTES}),
	CONSTRAINT "assets_sha256_hex_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "assets_contentType_check" CHECK ("contentType" in (${[...ASSET_CONTENT_TYPES].map((type) => `'${type}'`).join(", ")}))
);`,
    `CREATE TABLE "documentDrafts" (
	"artifactId" text PRIMARY KEY NOT NULL,
	"seq" integer DEFAULT 0 NOT NULL,
	"formatVersion" integer DEFAULT 1 NOT NULL,
	"state" jsonb NOT NULL,
	"updatedByUserId" text,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "documentDrafts_seq_check" CHECK ("seq" >= 0),
	CONSTRAINT "documentDrafts_formatVersion_check" CHECK ("formatVersion" >= 1)
);`,
    `CREATE TABLE "documentOperations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"artifactId" text NOT NULL,
	"seq" integer NOT NULL,
	"baseSeq" integer NOT NULL,
	"authorKind" text NOT NULL,
	"authorId" text NOT NULL,
	"ops" jsonb NOT NULL,
	"result" text NOT NULL,
	"idempotencyKey" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "documentOperations_seq_check" CHECK ("seq" >= 0),
	CONSTRAINT "documentOperations_baseSeq_check" CHECK ("baseSeq" >= 0),
	CONSTRAINT "documentOperations_authorKind_check" CHECK ("authorKind" in ('person', 'agent')),
	CONSTRAINT "documentOperations_result_check" CHECK ("result" in ('applied', 'rejected'))
);`,
    `ALTER TABLE "artifacts" DROP CONSTRAINT "artifacts_kind_check", ADD CONSTRAINT "artifacts_kind_check" CHECK ("kind" in ('html', 'markdown', 'canvas', 'deck'));`,
    `ALTER TABLE "artifactRevisions" ADD COLUMN "formatVersion" integer DEFAULT 1 NOT NULL;`,
    `ALTER TABLE "artifactRevisions" ADD COLUMN "seqFrom" integer DEFAULT 0 NOT NULL;`,
    `ALTER TABLE "artifactRevisions" ADD COLUMN "seqTo" integer DEFAULT 0 NOT NULL;`,
    `ALTER TABLE "artifactRevisions" ADD COLUMN "blockIndex" jsonb;`,
    `ALTER TABLE "artifacts" ADD COLUMN "publishedSeq" integer DEFAULT 0 NOT NULL;`,
    `ALTER TABLE "artifactAssets" ADD CONSTRAINT "artifactAssets_artifactId_artifacts_id_fk" FOREIGN KEY ("artifactId") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;`,
    `ALTER TABLE "artifactAssets" ADD CONSTRAINT "artifactAssets_assetSha256_assets_sha256_fk" FOREIGN KEY ("assetSha256") REFERENCES "public"."assets"("sha256") ON DELETE cascade ON UPDATE no action;`,
    `ALTER TABLE "documentDrafts" ADD CONSTRAINT "documentDrafts_artifactId_artifacts_id_fk" FOREIGN KEY ("artifactId") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;`,
    `ALTER TABLE "documentDrafts" ADD CONSTRAINT "documentDrafts_updatedByUserId_user_id_fk" FOREIGN KEY ("updatedByUserId") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;`,
    `ALTER TABLE "documentOperations" ADD CONSTRAINT "documentOperations_artifactId_artifacts_id_fk" FOREIGN KEY ("artifactId") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;`,
    `CREATE INDEX "artifactAssets_assetSha256_idx" ON "artifactAssets" USING btree ("assetSha256");`,
    `CREATE UNIQUE INDEX "documentOperations_artifactId_seq_unique" ON "documentOperations" USING btree ("artifactId","seq") WHERE "result" = 'applied';`,
    `CREATE UNIQUE INDEX "documentOperations_idempotencyKey_unique" ON "documentOperations" USING btree ("idempotencyKey");`,
    `ALTER TABLE "artifactRevisions" ADD CONSTRAINT "artifactRevisions_formatVersion_check" CHECK ("formatVersion" >= 1);`,
    `ALTER TABLE "artifactRevisions" ADD CONSTRAINT "artifactRevisions_seqRange_check" CHECK ("seqFrom" >= 0 and "seqTo" >= "seqFrom");`,
    `ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_publishedSeq_check" CHECK ("publishedSeq" >= 0);`,
  ]);
  assert.equal(
    /^(DROP|DELETE|UPDATE|INSERT|TRUNCATE)\b/i.test(sql0020),
    false,
    "additive tables, columns and constraints only",
  );
  const journal = JSON.parse(readFileSync(new URL("meta/_journal.json", drizzleDir), "utf8")) as {
    entries: { idx: number; tag: string }[];
  };
  assert.ok(journal.entries.length >= 43, "the journal chains every migration, the branch's included");
  assert.deepEqual(
    journal.entries.map((entry) => entry.idx),
    journal.entries.map((_, index) => index),
    "the journal index is contiguous from zero",
  );
  assert.equal(
    journal.entries.some((entry) => entry.tag.includes("docs_v2_history")),
    true,
    "the Docs v2 history migration is chained in the journal",
  );
  assert.deepEqual(
    readdirSync(drizzleDir)
      .filter((name) => name.endsWith(".sql"))
      .sort(),
    journal.entries.map((entry) => `${entry.tag}.sql`).sort(),
    "every journal entry owns one file and no superseded migration stays behind",
  );
  const snapshot = JSON.parse(readFileSync(new URL("meta/0020_snapshot.json", drizzleDir), "utf8")) as {
    prevId: string;
    tables: Record<string, { columns: Record<string, unknown> }>;
  };
  const previous = JSON.parse(readFileSync(new URL("meta/0019_snapshot.json", drizzleDir), "utf8")) as { id: string };
  assert.equal(snapshot.prevId, previous.id, "the snapshot chains onto the previous one");
  assert.deepEqual(Object.keys(snapshot.tables["public.documentOperations"]?.columns ?? {}), [
    "id",
    "artifactId",
    "seq",
    "baseSeq",
    "authorKind",
    "authorId",
    "ops",
    "result",
    "idempotencyKey",
    "createdAt",
  ]);
  assert.deepEqual(Object.keys(snapshot.tables["public.documentDrafts"]?.columns ?? {}), [
    "artifactId",
    "seq",
    "formatVersion",
    "state",
    "updatedByUserId",
    "updatedAt",
  ]);
});

test("the pinned-revision migration only adds one nullable column and its constraint", () => {
  const migration = readFileSync(new URL("0022_pinned_share_revision.sql", drizzleDir), "utf8");
  assert.deepEqual(statementsOf(migration), [
    `ALTER TABLE "artifactPublicLinks" ADD COLUMN "pinnedRevisionId" text;`,
    `ALTER TABLE "artifactPublicLinks" ADD CONSTRAINT "artifactPublicLinks_pinnedRevisionId_artifactRevisions_id_fk" FOREIGN KEY ("pinnedRevisionId") REFERENCES "public"."artifactRevisions"("id") ON DELETE cascade ON UPDATE no action;`,
  ]);
  assert.equal(/^(DROP|DELETE|UPDATE|INSERT|TRUNCATE)\b/i.test(migration), false, "no stored row is rewritten or lost");
  const links = columnsOf("artifactPublicLinks");
  assert.equal(
    links.get("pinnedRevisionId")?.notNull,
    false,
    "an unpinned link keeps following the latest publication",
  );
  const foreignKeys = getTableConfig(tables.artifactPublicLinks as PgTable).foreignKeys;
  const pinned = foreignKeys.find(
    (key) => key.getName() === "artifactPublicLinks_pinnedRevisionId_artifactRevisions_id_fk",
  );
  assert.ok(pinned, "the pin is a foreign key, never a free-form id");
  assert.equal(pinned.onDelete, "cascade");
});

test("the 0020 migration widens the stored kind to the four rows in one statement", () => {
  const sql0020 = readFileSync(new URL("0020_flaky_night_thrasher.sql", drizzleDir), "utf8");
  const kindStatements = statementsOf(sql0020).filter((statement) => statement.includes("artifacts_kind_check"));
  assert.deepEqual(kindStatements, [
    `ALTER TABLE "artifacts" DROP CONSTRAINT "artifacts_kind_check", ADD CONSTRAINT "artifacts_kind_check" CHECK ("kind" in ('html', 'markdown', 'canvas', 'deck'));`,
  ]);
  assert.equal(kindStatements.length, 1, "the drop and the add are one statement, so kind is never left unconstrained");
  const snapshot = JSON.parse(readFileSync(new URL("meta/0020_snapshot.json", drizzleDir), "utf8")) as {
    prevId: string;
    tables: Record<string, { checkConstraints: Record<string, { value: string }> }>;
  };
  const stored = [
    ...(snapshot.tables["public.artifacts"]?.checkConstraints["artifacts_kind_check"]?.value ?? "").matchAll(
      /'([^']+)'/g,
    ),
  ].map((match) => match[1]);
  assert.deepEqual(stored, [...ARTIFACT_KINDS], "the snapshot check and the registry agree on the four stored kinds");
});

test("the document-block migration only adds the block index table", () => {
  const migration = readFileSync(new URL("0024_friendly_vector.sql", drizzleDir), "utf8");
  assert.deepEqual(statementsOf(migration), [
    `CREATE TABLE "documentBlocks" (
	"artifactId" text NOT NULL,
	"blockId" text NOT NULL,
	"kind" text NOT NULL,
	"ordinal" integer NOT NULL,
	"line" integer NOT NULL,
	"endLine" integer NOT NULL,
	"hash" text NOT NULL,
	"seq" integer NOT NULL,
	"rev" integer NOT NULL,
	"meta" jsonb,
	"deletedAt" timestamp with time zone,
	CONSTRAINT "documentBlocks_artifactId_blockId_pk" PRIMARY KEY("artifactId","blockId"),
	CONSTRAINT "documentBlocks_blockId_check" CHECK ("blockId" ~ '^b_[0-9a-f]{8}$'),
	CONSTRAINT "documentBlocks_hash_check" CHECK ("hash" ~ '^[0-9a-f]{16}$'),
	CONSTRAINT "documentBlocks_line_check" CHECK ("line" >= 1),
	CONSTRAINT "documentBlocks_endLine_check" CHECK ("endLine" >= "line"),
	CONSTRAINT "documentBlocks_ordinal_check" CHECK ("ordinal" >= 0),
	CONSTRAINT "documentBlocks_seq_check" CHECK ("seq" >= 0),
	CONSTRAINT "documentBlocks_rev_check" CHECK ("rev" >= 0)
);`,
    `ALTER TABLE "documentBlocks" ADD CONSTRAINT "documentBlocks_artifactId_artifacts_id_fk" FOREIGN KEY ("artifactId") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;`,
    `CREATE INDEX "documentBlocks_artifactId_line_idx" ON "documentBlocks" USING btree ("artifactId","line");`,
  ]);
  assert.equal(
    /^(DROP|DELETE|UPDATE|INSERT|TRUNCATE)\b/i.test(migration),
    false,
    "additive table and index only, no stored row is rewritten or lost",
  );
  const blocks = columnsOf("documentBlocks");
  assert.equal(blocks.get("meta")?.notNull, false, "only pending and table blocks carry meta");
  assert.equal(
    blocks.get("deletedAt")?.notNull,
    false,
    "a deleted block keeps its row so a comment or a guard can still cite it",
  );
  assert.deepEqual(
    getTableConfig(tables.documentBlocks as PgTable).primaryKeys.map((key) => ({
      name: key.getName(),
      columns: key.columns.map((column) => column.name),
    })),
    [{ name: "documentBlocks_artifactId_tabId_blockId_pk", columns: ["artifactId", "tabId", "blockId"] }],
    "one minted block id per artifact and tab, never reused across artifacts",
  );
  assert.deepEqual(indexNames("documentBlocks"), [
    { name: "documentBlocks_artifactId_tabId_line_idx", unique: false, columns: ["artifactId", "tabId", "line"] },
  ]);
  assert.deepEqual(checkNames("documentBlocks"), [
    "documentBlocks_blockId_check",
    "documentBlocks_hash_check",
    "documentBlocks_line_check",
    "documentBlocks_endLine_check",
    "documentBlocks_ordinal_check",
    "documentBlocks_seq_check",
    "documentBlocks_rev_check",
  ]);
  const checks = [
    `CONSTRAINT "documentBlocks_blockId_check" CHECK ("blockId" ~ '^b_[0-9a-f]{8}$')`,
    `CONSTRAINT "documentBlocks_hash_check" CHECK ("hash" ~ '^[0-9a-f]{16}$')`,
    `CONSTRAINT "documentBlocks_line_check" CHECK ("line" >= 1)`,
    `CONSTRAINT "documentBlocks_endLine_check" CHECK ("endLine" >= "line")`,
  ];
  for (const clause of checks) assert.ok(migration.includes(clause), clause);
});

test("the payload-digest migration only adds one nullable column", () => {
  const sql = readFileSync(new URL("0023_operation_payload_digest.sql", drizzleDir), "utf8");
  assert.deepEqual(
    statementsOf(sql),
    ['ALTER TABLE "documentOperations" ADD COLUMN "payloadDigest" text;'],
    "an existing operation keeps working with no digest until its next write",
  );
});

test("the suggestion migration only adds two tables and their index", () => {
  const migration = readFileSync(new URL("0025_open_dracula.sql", drizzleDir), "utf8");
  assert.deepEqual(statementsOf(migration), [
    `CREATE TABLE "documentSuggestionOps" (
	"suggestionId" text NOT NULL,
	"opIndex" integer NOT NULL,
	"blockId" text NOT NULL,
	"ifHash" text NOT NULL,
	"op" jsonb NOT NULL,
	CONSTRAINT "documentSuggestionOps_suggestionId_opIndex_pk" PRIMARY KEY("suggestionId","opIndex"),
	CONSTRAINT "documentSuggestionOps_opIndex_check" CHECK ("opIndex" >= 0),
	CONSTRAINT "documentSuggestionOps_blockId_check" CHECK ("blockId" ~ '^b_[0-9a-f]{8}$'),
	CONSTRAINT "documentSuggestionOps_ifHash_check" CHECK ("ifHash" ~ '^[0-9a-f]{16}$')
);`,
    `CREATE TABLE "documentSuggestions" (
	"id" text PRIMARY KEY NOT NULL,
	"artifactId" text NOT NULL,
	"baseSeq" integer NOT NULL,
	"baseRev" integer NOT NULL,
	"authorKind" text NOT NULL,
	"authorId" text NOT NULL,
	"status" text NOT NULL,
	"asOf" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"decidedAt" timestamp with time zone,
	"decidedBy" text,
	CONSTRAINT "documentSuggestions_id_check" CHECK ("id" ~ '^sg_[0-9a-z]{12}$'),
	CONSTRAINT "documentSuggestions_baseSeq_check" CHECK ("baseSeq" >= 0),
	CONSTRAINT "documentSuggestions_baseRev_check" CHECK ("baseRev" >= 0),
	CONSTRAINT "documentSuggestions_authorKind_check" CHECK ("authorKind" in ('person', 'agent')),
	CONSTRAINT "documentSuggestions_status_check" CHECK ("status" in ('open', 'accepted', 'rejected', 'withdrawn')),
	CONSTRAINT "documentSuggestions_asOf_check" CHECK ("asOf" ~ '^[0-9a-f]{64}$')
);`,
    `ALTER TABLE "documentSuggestionOps" ADD CONSTRAINT "documentSuggestionOps_suggestionId_documentSuggestions_id_fk" FOREIGN KEY ("suggestionId") REFERENCES "public"."documentSuggestions"("id") ON DELETE cascade ON UPDATE no action;`,
    `ALTER TABLE "documentSuggestions" ADD CONSTRAINT "documentSuggestions_artifactId_artifacts_id_fk" FOREIGN KEY ("artifactId") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;`,
    `CREATE INDEX "documentSuggestions_artifactId_status_idx" ON "documentSuggestions" USING btree ("artifactId","status");`,
  ]);
  assert.equal(
    /^(DROP|DELETE|UPDATE|INSERT|TRUNCATE)\b/i.test(migration),
    false,
    "additive tables and one index only; the draft, its operations and its blocks are untouched",
  );
  assert.deepEqual([...DOCUMENT_SUGGESTION_STATUSES], ["open", "accepted", "rejected", "withdrawn"]);
  assert.deepEqual(checkNames("documentSuggestions"), [
    "documentSuggestions_id_check",
    "documentSuggestions_baseSeq_check",
    "documentSuggestions_baseRev_check",
    "documentSuggestions_authorKind_check",
    "documentSuggestions_status_check",
    "documentSuggestions_asOf_check",
  ]);
  assert.deepEqual(checkNames("documentSuggestionOps"), [
    "documentSuggestionOps_opIndex_check",
    "documentSuggestionOps_blockId_check",
    "documentSuggestionOps_ifHash_check",
  ]);
  assert.deepEqual(
    getTableConfig(tables.documentSuggestionOps as PgTable).primaryKeys.map((key) => ({
      name: key.getName(),
      columns: key.columns.map((column) => column.name),
    })),
    [{ name: "documentSuggestionOps_suggestionId_opIndex_pk", columns: ["suggestionId", "opIndex"] }],
    "one row per proposed operation, in the order it was proposed",
  );
  const decided = columnsOf("documentSuggestions");
  assert.equal(decided.get("decidedAt")?.notNull, false, "an open suggestion carries no decision time");
  assert.equal(decided.get("decidedBy")?.notNull, false, "an open suggestion carries no decider");
});

test("the tabs migration adds one tab table, one tab column per document row and the main backfill", () => {
  const migration = readFileSync(new URL("0026_dashing_lila_cheney.sql", drizzleDir), "utf8");
  const statements = statementsOf(migration);
  assert.deepEqual(statements, [
    `CREATE TABLE "documentTabs" (
	"artifactId" text NOT NULL,
	"tabId" text NOT NULL,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	"publishedSeq" integer DEFAULT 0 NOT NULL,
	"currentRevisionId" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "documentTabs_artifactId_tabId_pk" PRIMARY KEY("artifactId","tabId"),
	CONSTRAINT "documentTabs_tabId_check" CHECK ("tabId" ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
	CONSTRAINT "documentTabs_position_check" CHECK ("position" >= 0),
	CONSTRAINT "documentTabs_publishedSeq_check" CHECK ("publishedSeq" >= 0)
);`,
    `ALTER TABLE "artifactRevisions" ADD COLUMN "tabId" text DEFAULT 'main' NOT NULL;`,
    `ALTER TABLE "documentBlocks" ADD COLUMN "tabId" text DEFAULT 'main' NOT NULL;`,
    `ALTER TABLE "documentDrafts" ADD COLUMN "tabId" text DEFAULT 'main' NOT NULL;`,
    `ALTER TABLE "documentOperations" ADD COLUMN "tabId" text DEFAULT 'main' NOT NULL;`,
    `-- Every existing draft, operation, block and revision row is backfilled to the main tab by the tabId column default itself, so this migration runs no UPDATE over stored rows.
INSERT INTO "documentTabs" ("artifactId", "tabId", "name", "position", "publishedSeq", "currentRevisionId", "createdAt")
SELECT "artifacts"."id", 'main', 'Main', 0, "artifacts"."publishedSeq", "artifacts"."currentRevisionId", now()
FROM "artifacts"
INNER JOIN "documentDrafts" ON "documentDrafts"."artifactId" = "artifacts"."id"
WHERE "artifacts"."kind" = 'markdown';`,
    `ALTER TABLE "documentTabs" ADD CONSTRAINT "documentTabs_artifactId_artifacts_id_fk" FOREIGN KEY ("artifactId") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;`,
    `CREATE INDEX "documentTabs_artifactId_position_idx" ON "documentTabs" USING btree ("artifactId","position");`,
    `CREATE UNIQUE INDEX "artifactRevisions_artifactId_tabId_revision_unique" ON "artifactRevisions" USING btree ("artifactId","tabId","revision");`,
    `DROP INDEX "artifactRevisions_artifactId_revision_unique";`,
    `CREATE INDEX "documentBlocks_artifactId_tabId_line_idx" ON "documentBlocks" USING btree ("artifactId","tabId","line");`,
    `DROP INDEX "documentBlocks_artifactId_line_idx";`,
    `CREATE UNIQUE INDEX "documentOperations_artifactId_tabId_seq_unique" ON "documentOperations" USING btree ("artifactId","tabId","seq") WHERE "result" = 'applied';`,
    `DROP INDEX "documentOperations_artifactId_seq_unique";`,
    `ALTER TABLE "documentBlocks" DROP CONSTRAINT "documentBlocks_artifactId_blockId_pk";`,
    `ALTER TABLE "documentBlocks" ADD CONSTRAINT "documentBlocks_artifactId_tabId_blockId_pk" PRIMARY KEY("artifactId","tabId","blockId");`,
    `ALTER TABLE "documentDrafts" DROP CONSTRAINT "documentDrafts_pkey";`,
    `ALTER TABLE "documentDrafts" ADD CONSTRAINT "documentDrafts_artifactId_tabId_pk" PRIMARY KEY("artifactId","tabId");`,
  ]);
  const backfill = statements.find((statement) => statement.includes("INSERT INTO"));
  assert.ok(backfill, "the backfill is the only row-writing statement");
  assert.equal(
    statements.filter((statement) => /^INSERT INTO\b/i.test(statement.replace(/^--.*\n/i, ""))).length,
    1,
    "one backfill statement",
  );
  assert.equal(
    (backfill.match(/'main'/g) ?? []).length,
    1,
    "the tab id is one constant, so it mints only the main tab",
  );
  assert.ok(backfill.includes(`INNER JOIN "documentDrafts"`), "only artifacts that already have a draft get a tab");
  assert.equal(backfill.includes(`'html'`), false, "an html artifact keeps no tab");
  assert.equal(backfill.includes(`'canvas'`), false, "a canvas artifact keeps no tab");
  assert.equal(backfill.includes(`'deck'`), false, "a deck artifact keeps no tab");
  assert.ok(backfill.trimEnd().endsWith(`WHERE "artifacts"."kind" = 'markdown';`), "only markdown artifacts get a tab");
  for (const destructive of [/^DROP TABLE\b/im, /^TRUNCATE\b/im, /^DELETE\b/im, /^UPDATE\b/im])
    assert.equal(destructive.test(migration), false, `no data-destroying statement: ${destructive}`);
  const tabs = columnsOf("documentTabs");
  for (const [column, notNull] of [
    ["artifactId", true],
    ["tabId", true],
    ["name", true],
    ["position", true],
    ["publishedSeq", true],
    ["currentRevisionId", false],
    ["createdAt", true],
  ] as [string, boolean][])
    assert.equal(tabs.get(column)?.notNull, notNull, `documentTabs.${column} nullability`);
  assert.deepEqual(
    getTableConfig(tables.documentTabs as PgTable).primaryKeys.map((key) => ({
      name: key.getName(),
      columns: key.columns.map((column) => column.name),
    })),
    [{ name: "documentTabs_artifactId_tabId_pk", columns: ["artifactId", "tabId"] }],
    "one tab id per artifact",
  );
  assert.deepEqual(indexNames("documentTabs"), [
    { name: "documentTabs_artifactId_position_idx", unique: false, columns: ["artifactId", "position"] },
  ]);
  assert.deepEqual(checkNames("documentTabs"), [
    "documentTabs_tabId_check",
    "documentTabs_position_check",
    "documentTabs_publishedSeq_check",
  ]);
  for (const column of ["artifactRevisions", "documentBlocks", "documentDrafts", "documentOperations"])
    assert.equal(columnsOf(column).get("tabId")?.default, "main", `${column}.tabId defaults to the main tab`);
  assert.deepEqual(
    getTableConfig(tables.documentBlocks as PgTable).primaryKeys.map((key) => ({
      name: key.getName(),
      columns: key.columns.map((column) => column.name),
    })),
    [{ name: "documentBlocks_artifactId_tabId_blockId_pk", columns: ["artifactId", "tabId", "blockId"] }],
    "a block id stays unique inside its tab",
  );
});

test("the suggestion-tab migration only adds one tab column and replaces the suggestion index", () => {
  const migration = readFileSync(new URL("0027_marvelous_ink.sql", drizzleDir), "utf8");
  assert.deepEqual(statementsOf(migration), [
    `DROP INDEX "documentSuggestions_artifactId_status_idx";`,
    `ALTER TABLE "documentSuggestions" ADD COLUMN "tabId" text DEFAULT 'main' NOT NULL;`,
    `CREATE INDEX "documentSuggestions_artifactId_tabId_status_idx" ON "documentSuggestions" USING btree ("artifactId","tabId","status");`,
  ]);
  assert.equal(
    /^(DELETE|UPDATE|INSERT|TRUNCATE|DROP TABLE|ALTER TABLE "documentSuggestions" DROP)\b/im.test(migration),
    false,
    "an existing suggestion keeps its row, its author and its decision",
  );
  assert.equal(
    (migration.match(/^DROP /gm) ?? []).length,
    1,
    "the only drop retires the superseded index, never a row or a column",
  );
  assert.equal(
    (migration.match(/'main'/g) ?? []).length,
    1,
    "the tab id is one constant default, so every stored suggestion lands on the main tab",
  );
  assert.equal(columnsOf("documentSuggestions").get("tabId")?.default, "main", "a suggestion defaults to main");
  assert.deepEqual(indexNames("documentSuggestions"), [
    {
      name: "documentSuggestions_artifactId_tabId_status_idx",
      unique: false,
      columns: ["artifactId", "tabId", "status"],
    },
  ]);
  assert.deepEqual(checkNames("documentSuggestions"), [
    "documentSuggestions_id_check",
    "documentSuggestions_baseSeq_check",
    "documentSuggestions_baseRev_check",
    "documentSuggestions_authorKind_check",
    "documentSuggestions_status_check",
    "documentSuggestions_asOf_check",
  ]);
});

test("the block-anchor migration only widens the anchor-kind constraint", () => {
  const migration = readFileSync(new URL("0028_jazzy_mordo.sql", drizzleDir), "utf8");
  assert.deepEqual(statementsOf(migration), [
    `ALTER TABLE "artifactComments" DROP CONSTRAINT "artifactComments_anchor_kind_check";`,
    `ALTER TABLE "artifactComments" ADD CONSTRAINT "artifactComments_anchor_kind_check" CHECK ("anchor" is null or "anchor" ->> 'kind' in ('text-range', 'block', 'element', 'page-point', 'board-point', 'slide-point', 'artboard-point'));`,
  ]);
  assert.equal(
    /^(DELETE|UPDATE|INSERT|TRUNCATE|DROP TABLE|ALTER TABLE "artifactComments" DROP COLUMN)\b/im.test(migration),
    false,
    "every stored comment keeps its anchor, whatever kind it already holds",
  );
  assert.equal(
    (migration.match(/DROP CONSTRAINT/g) ?? []).length,
    1,
    "the only drop retires the superseded constraint, never a row or a column",
  );
  assert.equal((migration.match(/'block'/g) ?? []).length, 1, "the widened list adds exactly one kind");
});

test("the interior-anchor migration only widens the anchor-kind constraint", () => {
  const migration = readFileSync(new URL("0029_outstanding_gauntlet.sql", drizzleDir), "utf8");
  assert.deepEqual(statementsOf(migration), [
    `ALTER TABLE "artifactComments" DROP CONSTRAINT "artifactComments_anchor_kind_check";`,
    `ALTER TABLE "artifactComments" ADD CONSTRAINT "artifactComments_anchor_kind_check" CHECK ("anchor" is null or "anchor" ->> 'kind' in ('text-range', 'block', 'element', 'page-point', 'board-point', 'slide-point', 'artboard-point', 'interior-point'));`,
  ]);
  assert.equal(
    /^(DELETE|UPDATE|INSERT|TRUNCATE|DROP TABLE|ALTER TABLE "artifactComments" DROP COLUMN)\b/im.test(migration),
    false,
    "every stored comment keeps its anchor, whatever kind it already holds",
  );
  assert.equal(
    (migration.match(/DROP CONSTRAINT/g) ?? []).length,
    1,
    "the only drop retires the superseded constraint, never a row or a column",
  );
  assert.equal((migration.match(/'interior-point'/g) ?? []).length, 1, "the widened list adds exactly one kind");
});

test("the 0034 migration adds only the docs v2 reader constraints and chains its snapshot", () => {
  const migration = readFileSync(new URL("0034_docs_v2_readers_constraints.sql", drizzleDir), "utf8");
  const clauses = [
    `ALTER TABLE "artifactRevisions" ADD CONSTRAINT "artifactRevisions_formatVersion_allowlist_check" CHECK ("formatVersion" in (1, 2));`,
    `ALTER TABLE "documentDrafts" ADD CONSTRAINT "documentDrafts_formatVersion_allowlist_check" CHECK ("formatVersion" in (1, 2));`,
    `ALTER TABLE "documentDrafts" ADD CONSTRAINT "documentDrafts_kind_doc_check" CHECK (("state" ->> 'kind') is null or (("state" ->> 'kind') = 'doc' and "formatVersion" = 2));`,
    `ALTER TABLE "documentOperations" ADD CONSTRAINT "documentOperations_ops_log_check" CHECK (jsonb_typeof("ops") = 'array' or (jsonb_typeof("ops") = 'object' and "ops" ->> 'opFormat' = 'doc-v2' and "ops" ->> 'schemaVersion' = '1' and jsonb_typeof("ops" -> 'ops') = 'array'));`,
  ];
  for (const clause of clauses) assert.ok(migration.includes(clause), clause);
  assert.equal(
    /^(DROP|DELETE|UPDATE|INSERT|TRUNCATE)\b/im.test(migration),
    false,
    "additive constraints only, no data migration",
  );
  const snapshot = JSON.parse(readFileSync(new URL("meta/0034_snapshot.json", drizzleDir), "utf8")) as {
    id: string;
    prevId: string;
    tables: Record<string, { checkConstraints: Record<string, { name: string }> }>;
  };
  const previous = JSON.parse(readFileSync(new URL("meta/0033_snapshot.json", drizzleDir), "utf8")) as { id: string };
  assert.equal(snapshot.prevId, previous.id, "the snapshot chains onto 0033");
  for (const [table, expected] of [
    ["public.artifactRevisions", "artifactRevisions_formatVersion_allowlist_check"],
    ["public.documentDrafts", "documentDrafts_formatVersion_allowlist_check"],
    ["public.documentDrafts", "documentDrafts_kind_doc_check"],
    ["public.documentOperations", "documentOperations_ops_log_check"],
  ] as const) {
    assert.equal(
      Object.hasOwn(snapshot.tables[table]?.checkConstraints ?? {}, expected),
      true,
      `${table} snapshot carries ${expected}`,
    );
  }
});

test("the 0036 migration hardens docs v2 provenance, kind and map checks without NULL gaps", () => {
  const migration = readFileSync(new URL("0036_docs_v2_constraints_hardening.sql", drizzleDir), "utf8");
  assert.ok(
    migration.includes(
      `ADD CONSTRAINT "documentOperations_doc_v2_provenance_check" CHECK (not (jsonb_typeof("ops") = 'object' and coalesce("ops" ->> 'opFormat', '') = 'doc-v2') or ("surface" is not null and "transactionId" is not null and "sessionId" is not null and "incarnation" is not null and "payloadDigest" is not null));`,
    ),
    "v2 logs require non-null provenance and payloadDigest",
  );
  assert.ok(
    migration.includes(
      `ADD CONSTRAINT "documentDrafts_kind_doc_check" CHECK (((("state" ->> 'kind') is null) and ("formatVersion" = 1 or ("formatVersion" = 2 and "state" ? 'scene'))) or (coalesce("state" ->> 'kind', '') = 'doc' and "formatVersion" = 2 and "state" ? 'doc'));`,
    ),
    "v2 doc drafts require kind while v1 and scenes stay valid",
  );
  assert.equal(
    (migration.match(/coalesce\(/g) ?? []).length >= 6,
    true,
    "map and envelope checks reject missing fields instead of passing NULL",
  );
  assert.equal(
    /^(DELETE|UPDATE|INSERT|TRUNCATE)\b/im.test(migration),
    false,
    "constraint hardening only, no data migration",
  );
});

test("the 0040 migration only adds the tab trash table, its keys and its index", () => {
  const sql0040 = readFileSync(new URL("0040_docs_v2_tab_trash.sql", drizzleDir), "utf8");
  const statements = statementsOf(sql0040);
  assert.equal(statements.length, 4);
  assert.ok(statements[0]?.startsWith('CREATE TABLE "documentTabTrash" ('));
  assert.ok(statements[1]?.includes('ALTER TABLE "documentTabTrash" ADD CONSTRAINT'));
  assert.ok(statements[2]?.includes('ALTER TABLE "documentTabTrash" ADD CONSTRAINT'));
  assert.ok(statements[3]?.startsWith('CREATE INDEX "documentTabTrash_artifactId_deletedAt_idx"'));
  assert.equal(/^(DROP|DELETE|UPDATE|INSERT|TRUNCATE)\b/i.test(sql0040), false);
  const snapshot = JSON.parse(readFileSync(new URL("meta/0040_snapshot.json", drizzleDir), "utf8")) as {
    id: string;
    prevId: string;
    tables: Record<string, { columns?: Record<string, unknown> }>;
  };
  const provenance = JSON.parse(readFileSync(new URL("meta/0039_snapshot.json", drizzleDir), "utf8")) as {
    id: string;
    tables: Record<string, { columns?: Record<string, unknown> }>;
  };
  assert.equal(snapshot.prevId, provenance.id, "the 0040 snapshot chains onto the provenance 0039 snapshot");
  assert.equal(Object.hasOwn(snapshot.tables, "public.documentTabTrash"), true);
  assert.equal(
    Object.hasOwn(provenance.tables["public.documentDrafts"]?.columns ?? {}, "provenance"),
    true,
    "the provenance snapshot keeps its draft provenance column",
  );
});

test("the comments collaboration migration adds thread metadata and widens the doc-v2 anchor kind additively", () => {
  const migration = readFileSync(new URL("0041_docs_v2_comments.sql", drizzleDir), "utf8");
  assert.deepEqual(statementsOf(migration), [
    `ALTER TABLE "artifactComments" DROP CONSTRAINT "artifactComments_anchor_kind_check";`,
    `ALTER TABLE "artifactComments" ADD COLUMN "assigneeId" text;`,
    `ALTER TABLE "artifactComments" ADD COLUMN "mentions" jsonb DEFAULT '[]'::jsonb NOT NULL;`,
    `ALTER TABLE "artifactComments" ADD COLUMN "reactions" jsonb DEFAULT '[]'::jsonb NOT NULL;`,
    `ALTER TABLE "artifactComments" ADD COLUMN "readBy" jsonb DEFAULT '[]'::jsonb NOT NULL;`,
    `ALTER TABLE "artifactComments" ADD COLUMN "editedAt" timestamp with time zone;`,
    `ALTER TABLE "artifactComments" ADD CONSTRAINT "artifactComments_assigneeId_user_id_fk" FOREIGN KEY ("assigneeId") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;`,
    `ALTER TABLE "artifactComments" ADD CONSTRAINT "artifactComments_mentions_array_check" CHECK (jsonb_typeof("mentions") = 'array');`,
    `ALTER TABLE "artifactComments" ADD CONSTRAINT "artifactComments_reactions_array_check" CHECK (jsonb_typeof("reactions") = 'array');`,
    `ALTER TABLE "artifactComments" ADD CONSTRAINT "artifactComments_readBy_array_check" CHECK (jsonb_typeof("readBy") = 'array');`,
    `ALTER TABLE "artifactComments" ADD CONSTRAINT "artifactComments_reply_assignee_check" CHECK ("parentId" is null or "assigneeId" is null);`,
    `ALTER TABLE "artifactComments" ADD CONSTRAINT "artifactComments_anchor_kind_check" CHECK ("anchor" is null or "anchor" ->> 'kind' in ('text-range', 'doc-v2', 'block', 'element', 'page-point', 'board-point', 'slide-point', 'artboard-point', 'interior-point'));`,
  ]);
  assert.equal(
    /^(DELETE|UPDATE|INSERT|TRUNCATE)\b/im.test(migration),
    false,
    "existing comment rows are never rewritten or lost",
  );
  assert.equal(/^DROP TABLE\b/im.test(migration), false, "no stored conversation table is dropped");
  assert.equal(
    /ALTER TABLE "artifactComments" DROP COLUMN\b/im.test(migration),
    false,
    "no stored conversation column is dropped",
  );
  assert.equal(
    (migration.match(/DROP CONSTRAINT/g) ?? []).length,
    1,
    "the only drop retires the superseded anchor-kind constraint",
  );
  for (const column of ["mentions", "reactions", "readBy"] as const) {
    const declared = columnsOf("artifactComments").get(column);
    assert.equal(declared?.notNull, true, `${column} defaults to an empty array for existing rows`);
  }
  assert.equal(columnsOf("artifactComments").get("assigneeId")?.notNull, false);
  assert.equal(columnsOf("artifactComments").get("editedAt")?.notNull, false);
  for (const constraint of [
    "artifactComments_mentions_array_check",
    "artifactComments_reactions_array_check",
    "artifactComments_readBy_array_check",
    "artifactComments_reply_assignee_check",
  ])
    assert.ok(checkNames("artifactComments").includes(constraint), constraint);
  const snapshot = JSON.parse(readFileSync(new URL("meta/0041_snapshot.json", drizzleDir), "utf8")) as {
    id: string;
    prevId: string;
    tables: Record<string, { columns: Record<string, unknown>; checkConstraints: Record<string, unknown> }>;
  };
  const previous = JSON.parse(readFileSync(new URL("meta/0040_snapshot.json", drizzleDir), "utf8")) as { id: string };
  assert.equal(snapshot.prevId, previous.id, "the snapshot chains onto 0040");
  assert.equal(
    Object.hasOwn(snapshot.tables, "public.documentTabTrash"),
    true,
    "the snapshot keeps the tab trash table",
  );
  assert.equal(
    Object.hasOwn((snapshot.tables["public.documentDrafts"]?.columns ?? {}) as Record<string, unknown>, "provenance"),
    true,
    "the snapshot keeps the draft provenance column",
  );
  assert.ok(
    Object.hasOwn(snapshot.tables["public.artifactComments"]?.columns ?? {}, "assigneeId"),
    "the snapshot carries the collaboration columns",
  );
  assert.ok(
    Object.hasOwn(
      snapshot.tables["public.artifactComments"]?.checkConstraints ?? {},
      "artifactComments_anchor_kind_check",
    ),
  );
});
