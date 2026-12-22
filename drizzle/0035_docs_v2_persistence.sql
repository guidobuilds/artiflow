CREATE TABLE "documentConversionMaps" (
	"artifactId" text PRIMARY KEY NOT NULL,
	"formatVersion" integer DEFAULT 1 NOT NULL,
	"kind" text DEFAULT 'doc-v2-conversion-map' NOT NULL,
	"schemaVersion" integer DEFAULT 1 NOT NULL,
	"map" jsonb NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "documentConversionMaps_formatVersion_check" CHECK ("formatVersion" = 1),
	CONSTRAINT "documentConversionMaps_kind_check" CHECK ("kind" = 'doc-v2-conversion-map'),
	CONSTRAINT "documentConversionMaps_schemaVersion_check" CHECK ("schemaVersion" = 1),
	CONSTRAINT "documentConversionMaps_map_object_check" CHECK (jsonb_typeof("map") = 'object'),
	CONSTRAINT "documentConversionMaps_map_envelope_check" CHECK ("map" ->> 'formatVersion' = '1' and "map" ->> 'kind' = 'doc-v2-conversion-map' and "map" ->> 'schemaVersion' = '1'),
	CONSTRAINT "documentConversionMaps_map_artifactId_check" CHECK ("map" ->> 'artifactId' = "artifactId"),
	CONSTRAINT "documentConversionMaps_map_tabs_object_check" CHECK (jsonb_typeof("map" -> 'tabs') = 'object')
);
--> statement-breakpoint
CREATE TABLE "documentV2Requests" (
	"requestKey" text PRIMARY KEY NOT NULL,
	"artifactId" text NOT NULL,
	"requestDigest" text NOT NULL,
	"authorId" text NOT NULL,
	"authorKind" text NOT NULL,
	"surface" text NOT NULL,
	"sessionId" text NOT NULL,
	"incarnation" text NOT NULL,
	"transactionIds" jsonb NOT NULL,
	"result" jsonb NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "documentV2Requests_requestKey_check" CHECK (char_length("requestKey") >= 1 and char_length("requestKey") <= 200),
	CONSTRAINT "documentV2Requests_requestDigest_hex_check" CHECK ("requestDigest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "documentV2Requests_authorKind_check" CHECK ("authorKind" in ('person', 'agent')),
	CONSTRAINT "documentV2Requests_surface_check" CHECK ("surface" in ('web', 'mcp', 'plugin', 'api')),
	CONSTRAINT "documentV2Requests_sessionId_check" CHECK (char_length("sessionId") >= 1 and char_length("sessionId") <= 200),
	CONSTRAINT "documentV2Requests_incarnation_check" CHECK (char_length("incarnation") >= 1 and char_length("incarnation") <= 200),
	CONSTRAINT "documentV2Requests_transactionIds_array_check" CHECK (jsonb_typeof("transactionIds") = 'array'),
	CONSTRAINT "documentV2Requests_result_object_check" CHECK (jsonb_typeof("result") = 'object')
);
--> statement-breakpoint
ALTER TABLE "documentDrafts" ADD COLUMN "anchors" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "documentDrafts" ADD COLUMN "anchorMap" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "documentOperations" ADD COLUMN "surface" text;--> statement-breakpoint
ALTER TABLE "documentOperations" ADD COLUMN "transactionId" text;--> statement-breakpoint
ALTER TABLE "documentOperations" ADD COLUMN "sessionId" text;--> statement-breakpoint
ALTER TABLE "documentOperations" ADD COLUMN "incarnation" text;--> statement-breakpoint
ALTER TABLE "documentConversionMaps" ADD CONSTRAINT "documentConversionMaps_artifactId_artifacts_id_fk" FOREIGN KEY ("artifactId") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documentV2Requests" ADD CONSTRAINT "documentV2Requests_artifactId_artifacts_id_fk" FOREIGN KEY ("artifactId") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documentV2Requests_artifactId_idx" ON "documentV2Requests" USING btree ("artifactId");--> statement-breakpoint
ALTER TABLE "documentDrafts" ADD CONSTRAINT "documentDrafts_anchors_array_check" CHECK (jsonb_typeof("anchors") = 'array');--> statement-breakpoint
ALTER TABLE "documentDrafts" ADD CONSTRAINT "documentDrafts_anchorMap_object_check" CHECK (jsonb_typeof("anchorMap") = 'object');--> statement-breakpoint
ALTER TABLE "documentOperations" ADD CONSTRAINT "documentOperations_surface_check" CHECK ("surface" is null or "surface" in ('web', 'mcp', 'plugin', 'api'));--> statement-breakpoint
ALTER TABLE "documentOperations" ADD CONSTRAINT "documentOperations_transactionId_check" CHECK ("transactionId" is null or (char_length("transactionId") >= 1 and char_length("transactionId") <= 200));--> statement-breakpoint
ALTER TABLE "documentOperations" ADD CONSTRAINT "documentOperations_sessionId_check" CHECK ("sessionId" is null or (char_length("sessionId") >= 1 and char_length("sessionId") <= 200));--> statement-breakpoint
ALTER TABLE "documentOperations" ADD CONSTRAINT "documentOperations_incarnation_check" CHECK ("incarnation" is null or (char_length("incarnation") >= 1 and char_length("incarnation") <= 200));