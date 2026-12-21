CREATE TABLE "documentV2ProtectionEvents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"artifactId" text NOT NULL,
	"tabId" text NOT NULL,
	"nodeId" text NOT NULL,
	"action" text NOT NULL,
	"authorId" text NOT NULL,
	"authorKind" text NOT NULL,
	"surface" text NOT NULL,
	"sessionId" text NOT NULL,
	"incarnation" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "documentV2ProtectionEvents_tabId_check" CHECK ("tabId" ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
	CONSTRAINT "documentV2ProtectionEvents_nodeId_check" CHECK ("nodeId" ~ '^n_[0-9a-f]{32}$'),
	CONSTRAINT "documentV2ProtectionEvents_action_check" CHECK ("action" in ('protect', 'unprotect')),
	CONSTRAINT "documentV2ProtectionEvents_authorKind_check" CHECK ("authorKind" in ('person', 'agent')),
	CONSTRAINT "documentV2ProtectionEvents_surface_check" CHECK ("surface" in ('web', 'mcp', 'plugin', 'api')),
	CONSTRAINT "documentV2ProtectionEvents_sessionId_check" CHECK (char_length("sessionId") >= 1 and char_length("sessionId") <= 200),
	CONSTRAINT "documentV2ProtectionEvents_incarnation_check" CHECK (char_length("incarnation") >= 1 and char_length("incarnation") <= 200)
);
--> statement-breakpoint
CREATE TABLE "documentV2Versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"versionId" uuid NOT NULL,
	"artifactId" text NOT NULL,
	"kind" text NOT NULL,
	"action" text NOT NULL,
	"name" text,
	"tabId" text NOT NULL,
	"seq" integer NOT NULL,
	"state" jsonb NOT NULL,
	"anchors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"anchorMap" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"authorId" text NOT NULL,
	"authorKind" text NOT NULL,
	"surface" text NOT NULL,
	"sessionId" text NOT NULL,
	"incarnation" text NOT NULL,
	"restoredFromVersionId" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "documentV2Versions_kind_check" CHECK ("kind" in ('automatic', 'named')),
	CONSTRAINT "documentV2Versions_action_check" CHECK ("action" in ('edit', 'restore', 'named')),
	CONSTRAINT "documentV2Versions_name_check" CHECK (("kind" = 'named' and "action" = 'named' and "name" is not null and char_length("name") >= 1 and char_length("name") <= 120) or ("kind" = 'automatic' and "action" in ('edit', 'restore') and "name" is null)),
	CONSTRAINT "documentV2Versions_tabId_check" CHECK ("tabId" ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
	CONSTRAINT "documentV2Versions_seq_check" CHECK ("seq" >= 0),
	CONSTRAINT "documentV2Versions_state_doc_check" CHECK (jsonb_typeof("state") = 'object' and coalesce("state" ->> 'kind', '') = 'doc' and coalesce("state" ->> 'formatVersion', '') = '2'),
	CONSTRAINT "documentV2Versions_anchors_array_check" CHECK (jsonb_typeof("anchors") = 'array'),
	CONSTRAINT "documentV2Versions_anchorMap_object_check" CHECK (jsonb_typeof("anchorMap") = 'object'),
	CONSTRAINT "documentV2Versions_authorKind_check" CHECK ("authorKind" in ('person', 'agent')),
	CONSTRAINT "documentV2Versions_surface_check" CHECK ("surface" in ('web', 'mcp', 'plugin', 'api')),
	CONSTRAINT "documentV2Versions_sessionId_check" CHECK (char_length("sessionId") >= 1 and char_length("sessionId") <= 200),
	CONSTRAINT "documentV2Versions_incarnation_check" CHECK (char_length("incarnation") >= 1 and char_length("incarnation") <= 200),
	CONSTRAINT "documentV2Versions_restoredFrom_check" CHECK ("restoredFromVersionId" is null or char_length("restoredFromVersionId") <= 128)
);
--> statement-breakpoint
ALTER TABLE "documentV2ProtectionEvents" ADD CONSTRAINT "documentV2ProtectionEvents_artifactId_artifacts_id_fk" FOREIGN KEY ("artifactId") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documentV2Versions" ADD CONSTRAINT "documentV2Versions_artifactId_artifacts_id_fk" FOREIGN KEY ("artifactId") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documentV2ProtectionEvents_artifactId_createdAt_idx" ON "documentV2ProtectionEvents" USING btree ("artifactId","createdAt");--> statement-breakpoint
CREATE UNIQUE INDEX "documentV2Versions_versionId_tabId_unique" ON "documentV2Versions" USING btree ("versionId","tabId");--> statement-breakpoint
CREATE INDEX "documentV2Versions_artifactId_createdAt_idx" ON "documentV2Versions" USING btree ("artifactId","createdAt");