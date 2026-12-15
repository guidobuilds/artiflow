CREATE TABLE "generationRequestKeys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ownerId" text NOT NULL,
	"operation" text NOT NULL,
	"key" text NOT NULL,
	"payloadDigest" text NOT NULL,
	"artifactId" text,
	"sessionId" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"completedAt" timestamp with time zone,
	CONSTRAINT "generationRequestKeys_operation_check" CHECK ("operation" in ('start', 'update')),
	CONSTRAINT "generationRequestKeys_key_chars_check" CHECK (char_length("key") >= 1 and char_length("key") <= 200),
	CONSTRAINT "generationRequestKeys_payloadDigest_hex_check" CHECK ("payloadDigest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "generationRequestKeys_completed_check" CHECK (("completedAt" is null and "artifactId" is null and "sessionId" is null) or ("completedAt" is not null and "artifactId" is not null and "sessionId" is not null))
);
--> statement-breakpoint
CREATE TABLE "generationSessions" (
	"id" text PRIMARY KEY NOT NULL,
	"artifactId" text NOT NULL,
	"ownerId" text NOT NULL,
	"tabId" text DEFAULT 'main' NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"activity" text DEFAULT 'working' NOT NULL,
	"currentIntent" jsonb,
	"plan" jsonb NOT NULL,
	"progressSeq" integer DEFAULT 0 NOT NULL,
	"shareableSeq" integer DEFAULT 0 NOT NULL,
	"shareable" jsonb NOT NULL,
	"lastActivityAt" timestamp with time zone DEFAULT now() NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"closedAt" timestamp with time zone,
	CONSTRAINT "generationSessions_tabId_check" CHECK ("tabId" ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
	CONSTRAINT "generationSessions_kind_check" CHECK ("kind" in ('markdown', 'canvas')),
	CONSTRAINT "generationSessions_status_check" CHECK ("status" in ('active', 'completed', 'cancelled', 'failed')),
	CONSTRAINT "generationSessions_activity_check" CHECK ("activity" in ('working', 'idle')),
	CONSTRAINT "generationSessions_progressSeq_check" CHECK ("progressSeq" >= 0),
	CONSTRAINT "generationSessions_shareableSeq_check" CHECK ("shareableSeq" >= 0),
	CONSTRAINT "generationSessions_plan_array_check" CHECK (jsonb_typeof("plan") = 'array'),
	CONSTRAINT "generationSessions_currentIntent_object_check" CHECK ("currentIntent" is null or jsonb_typeof("currentIntent") = 'object'),
	CONSTRAINT "generationSessions_shareable_object_check" CHECK (jsonb_typeof("shareable") = 'object'),
	CONSTRAINT "generationSessions_closedAt_check" CHECK (("status" = 'active' and "closedAt" is null) or ("status" <> 'active' and "closedAt" is not null))
);
--> statement-breakpoint
ALTER TABLE "generationRequestKeys" ADD CONSTRAINT "generationRequestKeys_ownerId_user_id_fk" FOREIGN KEY ("ownerId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generationRequestKeys" ADD CONSTRAINT "generationRequestKeys_artifactId_artifacts_id_fk" FOREIGN KEY ("artifactId") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generationRequestKeys" ADD CONSTRAINT "generationRequestKeys_sessionId_generationSessions_id_fk" FOREIGN KEY ("sessionId") REFERENCES "public"."generationSessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generationSessions" ADD CONSTRAINT "generationSessions_artifactId_artifacts_id_fk" FOREIGN KEY ("artifactId") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generationSessions" ADD CONSTRAINT "generationSessions_ownerId_user_id_fk" FOREIGN KEY ("ownerId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "generationRequestKeys_ownerId_operation_key_unique" ON "generationRequestKeys" USING btree ("ownerId","operation","key");--> statement-breakpoint
CREATE INDEX "generationRequestKeys_sessionId_idx" ON "generationRequestKeys" USING btree ("sessionId");--> statement-breakpoint
CREATE INDEX "generationRequestKeys_artifactId_idx" ON "generationRequestKeys" USING btree ("artifactId");--> statement-breakpoint
CREATE UNIQUE INDEX "generationSessions_artifactId_tabId_unique" ON "generationSessions" USING btree ("artifactId","tabId");--> statement-breakpoint
CREATE INDEX "generationSessions_ownerId_idx" ON "generationSessions" USING btree ("ownerId");--> statement-breakpoint
CREATE INDEX "generationSessions_artifactId_idx" ON "generationSessions" USING btree ("artifactId");