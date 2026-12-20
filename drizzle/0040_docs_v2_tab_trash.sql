CREATE TABLE "documentTabTrash" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"artifactId" text NOT NULL,
	"tabId" text NOT NULL,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	"formatVersion" integer NOT NULL,
	"seq" integer NOT NULL,
	"state" jsonb NOT NULL,
	"anchors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"anchorMap" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"protectedNodes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"deletedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"deletedByUserId" text,
	CONSTRAINT "documentTabTrash_tabId_check" CHECK ("tabId" ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
	CONSTRAINT "documentTabTrash_position_check" CHECK ("position" >= 0),
	CONSTRAINT "documentTabTrash_seq_check" CHECK ("seq" >= 0),
	CONSTRAINT "documentTabTrash_formatVersion_allowlist_check" CHECK ("formatVersion" in (1, 2)),
	CONSTRAINT "documentTabTrash_anchors_array_check" CHECK (jsonb_typeof("anchors") = 'array'),
	CONSTRAINT "documentTabTrash_anchorMap_object_check" CHECK (jsonb_typeof("anchorMap") = 'object'),
	CONSTRAINT "documentTabTrash_protectedNodes_array_check" CHECK (jsonb_typeof("protectedNodes") = 'array')
);
--> statement-breakpoint
ALTER TABLE "documentTabTrash" ADD CONSTRAINT "documentTabTrash_artifactId_artifacts_id_fk" FOREIGN KEY ("artifactId") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documentTabTrash" ADD CONSTRAINT "documentTabTrash_deletedByUserId_user_id_fk" FOREIGN KEY ("deletedByUserId") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documentTabTrash_artifactId_deletedAt_idx" ON "documentTabTrash" USING btree ("artifactId","deletedAt");