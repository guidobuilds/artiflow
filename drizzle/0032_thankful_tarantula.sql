CREATE TABLE "generationBatches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sessionId" text NOT NULL,
	"artifactId" text NOT NULL,
	"tabId" text DEFAULT 'main' NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"payloadDigest" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"contentSeq" integer,
	"result" jsonb,
	"failure" jsonb,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "generationBatches_tabId_check" CHECK ("tabId" ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
	CONSTRAINT "generationBatches_kind_check" CHECK ("kind" in ('markdown', 'canvas')),
	CONSTRAINT "generationBatches_status_check" CHECK ("status" in ('pending', 'content_applied', 'completed', 'rejected')),
	CONSTRAINT "generationBatches_key_chars_check" CHECK (char_length("key") >= 1 and char_length("key") <= 200),
	CONSTRAINT "generationBatches_payloadDigest_hex_check" CHECK ("payloadDigest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "generationBatches_contentSeq_check" CHECK ("contentSeq" is null or "contentSeq" >= 0),
	CONSTRAINT "generationBatches_result_object_check" CHECK ("result" is null or jsonb_typeof("result") = 'object'),
	CONSTRAINT "generationBatches_failure_object_check" CHECK ("failure" is null or jsonb_typeof("failure") = 'object')
);
--> statement-breakpoint
ALTER TABLE "generationBatches" ADD CONSTRAINT "generationBatches_sessionId_generationSessions_id_fk" FOREIGN KEY ("sessionId") REFERENCES "public"."generationSessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generationBatches" ADD CONSTRAINT "generationBatches_artifactId_artifacts_id_fk" FOREIGN KEY ("artifactId") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "generationBatches_sessionId_key_unique" ON "generationBatches" USING btree ("sessionId","key");--> statement-breakpoint
CREATE INDEX "generationBatches_sessionId_idx" ON "generationBatches" USING btree ("sessionId");--> statement-breakpoint
CREATE INDEX "generationBatches_artifactId_idx" ON "generationBatches" USING btree ("artifactId");