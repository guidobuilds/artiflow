CREATE TABLE "documentTabs" (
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
);
--> statement-breakpoint
ALTER TABLE "artifactRevisions" ADD COLUMN "tabId" text DEFAULT 'main' NOT NULL;--> statement-breakpoint
ALTER TABLE "documentBlocks" ADD COLUMN "tabId" text DEFAULT 'main' NOT NULL;--> statement-breakpoint
ALTER TABLE "documentDrafts" ADD COLUMN "tabId" text DEFAULT 'main' NOT NULL;--> statement-breakpoint
ALTER TABLE "documentOperations" ADD COLUMN "tabId" text DEFAULT 'main' NOT NULL;--> statement-breakpoint
-- Every existing draft, operation, block and revision row is backfilled to the main tab by the tabId column default itself, so this migration runs no UPDATE over stored rows.
INSERT INTO "documentTabs" ("artifactId", "tabId", "name", "position", "publishedSeq", "currentRevisionId", "createdAt")
SELECT "artifacts"."id", 'main', 'Main', 0, "artifacts"."publishedSeq", "artifacts"."currentRevisionId", now()
FROM "artifacts"
INNER JOIN "documentDrafts" ON "documentDrafts"."artifactId" = "artifacts"."id"
WHERE "artifacts"."kind" = 'markdown';--> statement-breakpoint
ALTER TABLE "documentTabs" ADD CONSTRAINT "documentTabs_artifactId_artifacts_id_fk" FOREIGN KEY ("artifactId") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documentTabs_artifactId_position_idx" ON "documentTabs" USING btree ("artifactId","position");--> statement-breakpoint
CREATE UNIQUE INDEX "artifactRevisions_artifactId_tabId_revision_unique" ON "artifactRevisions" USING btree ("artifactId","tabId","revision");--> statement-breakpoint
DROP INDEX "artifactRevisions_artifactId_revision_unique";--> statement-breakpoint
CREATE INDEX "documentBlocks_artifactId_tabId_line_idx" ON "documentBlocks" USING btree ("artifactId","tabId","line");--> statement-breakpoint
DROP INDEX "documentBlocks_artifactId_line_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "documentOperations_artifactId_tabId_seq_unique" ON "documentOperations" USING btree ("artifactId","tabId","seq") WHERE "result" = 'applied';--> statement-breakpoint
DROP INDEX "documentOperations_artifactId_seq_unique";--> statement-breakpoint
ALTER TABLE "documentBlocks" DROP CONSTRAINT "documentBlocks_artifactId_blockId_pk";--> statement-breakpoint
ALTER TABLE "documentBlocks" ADD CONSTRAINT "documentBlocks_artifactId_tabId_blockId_pk" PRIMARY KEY("artifactId","tabId","blockId");--> statement-breakpoint
ALTER TABLE "documentDrafts" DROP CONSTRAINT "documentDrafts_pkey";--> statement-breakpoint
ALTER TABLE "documentDrafts" ADD CONSTRAINT "documentDrafts_artifactId_tabId_pk" PRIMARY KEY("artifactId","tabId");
