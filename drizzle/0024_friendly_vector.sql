CREATE TABLE "documentBlocks" (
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
);
--> statement-breakpoint
ALTER TABLE "documentBlocks" ADD CONSTRAINT "documentBlocks_artifactId_artifacts_id_fk" FOREIGN KEY ("artifactId") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documentBlocks_artifactId_line_idx" ON "documentBlocks" USING btree ("artifactId","line");