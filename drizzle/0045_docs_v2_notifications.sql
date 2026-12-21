CREATE TABLE "documentV2Notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recipientId" text NOT NULL,
	"artifactId" text NOT NULL,
	"kind" text NOT NULL,
	"surface" text NOT NULL,
	"actorId" text,
	"actorKind" text NOT NULL,
	"interventionKey" text NOT NULL,
	"dedupeKey" text NOT NULL,
	"target" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"readAt" timestamp with time zone,
	CONSTRAINT "documentV2Notifications_kind_check" CHECK ("kind" in ('invitation', 'mention', 'assignment', 'reply', 'suggestion', 'decision', 'interruption')),
	CONSTRAINT "documentV2Notifications_surface_check" CHECK ("surface" in ('web', 'mcp', 'plugin', 'api')),
	CONSTRAINT "documentV2Notifications_actorKind_check" CHECK ("actorKind" in ('person', 'agent')),
	CONSTRAINT "documentV2Notifications_interventionKey_check" CHECK (char_length("interventionKey") >= 1 and char_length("interventionKey") <= 260),
	CONSTRAINT "documentV2Notifications_dedupeKey_hex_check" CHECK ("dedupeKey" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "documentV2Notifications_target_object_check" CHECK (jsonb_typeof("target") = 'object'),
	CONSTRAINT "documentV2Notifications_target_ids_check" CHECK ("target" - 'tabId' - 'commentId' - 'suggestionId' - 'generationSessionId' - 'shareId' - 'nodeId' - 'sectionNodeId' = '{}'::jsonb)
);
--> statement-breakpoint
ALTER TABLE "documentV2Notifications" ADD CONSTRAINT "documentV2Notifications_recipientId_user_id_fk" FOREIGN KEY ("recipientId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documentV2Notifications" ADD CONSTRAINT "documentV2Notifications_artifactId_artifacts_id_fk" FOREIGN KEY ("artifactId") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documentV2Notifications" ADD CONSTRAINT "documentV2Notifications_actorId_user_id_fk" FOREIGN KEY ("actorId") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "documentV2Notifications_recipientId_dedupeKey_unique" ON "documentV2Notifications" USING btree ("recipientId","dedupeKey");--> statement-breakpoint
CREATE INDEX "documentV2Notifications_recipientId_createdAt_idx" ON "documentV2Notifications" USING btree ("recipientId","createdAt");--> statement-breakpoint
CREATE INDEX "documentV2Notifications_artifactId_idx" ON "documentV2Notifications" USING btree ("artifactId");