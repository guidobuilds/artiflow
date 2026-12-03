CREATE TABLE "documentSuggestionOps" (
	"suggestionId" text NOT NULL,
	"opIndex" integer NOT NULL,
	"blockId" text NOT NULL,
	"ifHash" text NOT NULL,
	"op" jsonb NOT NULL,
	CONSTRAINT "documentSuggestionOps_suggestionId_opIndex_pk" PRIMARY KEY("suggestionId","opIndex"),
	CONSTRAINT "documentSuggestionOps_opIndex_check" CHECK ("opIndex" >= 0),
	CONSTRAINT "documentSuggestionOps_blockId_check" CHECK ("blockId" ~ '^b_[0-9a-f]{8}$'),
	CONSTRAINT "documentSuggestionOps_ifHash_check" CHECK ("ifHash" ~ '^[0-9a-f]{16}$')
);
--> statement-breakpoint
CREATE TABLE "documentSuggestions" (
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
);
--> statement-breakpoint
ALTER TABLE "documentSuggestionOps" ADD CONSTRAINT "documentSuggestionOps_suggestionId_documentSuggestions_id_fk" FOREIGN KEY ("suggestionId") REFERENCES "public"."documentSuggestions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documentSuggestions" ADD CONSTRAINT "documentSuggestions_artifactId_artifacts_id_fk" FOREIGN KEY ("artifactId") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documentSuggestions_artifactId_status_idx" ON "documentSuggestions" USING btree ("artifactId","status");