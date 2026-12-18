CREATE TABLE "artifactEditAnnouncements" (
	"id" text PRIMARY KEY NOT NULL,
	"artifactId" text NOT NULL,
	"ownerId" text NOT NULL,
	"tabId" text DEFAULT 'main' NOT NULL,
	"kind" text NOT NULL,
	"target" jsonb NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	CONSTRAINT "artifactEditAnnouncements_tabId_check" CHECK ("tabId" ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
	CONSTRAINT "artifactEditAnnouncements_kind_check" CHECK ("kind" in ('markdown', 'canvas')),
	CONSTRAINT "artifactEditAnnouncements_target_object_check" CHECK (jsonb_typeof("target") = 'object')
);
--> statement-breakpoint
ALTER TABLE "artifactEditAnnouncements" ADD CONSTRAINT "artifactEditAnnouncements_artifactId_artifacts_id_fk" FOREIGN KEY ("artifactId") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifactEditAnnouncements" ADD CONSTRAINT "artifactEditAnnouncements_ownerId_user_id_fk" FOREIGN KEY ("ownerId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "artifactEditAnnouncements_artifactId_tabId_unique" ON "artifactEditAnnouncements" USING btree ("artifactId","tabId");--> statement-breakpoint
CREATE INDEX "artifactEditAnnouncements_ownerId_idx" ON "artifactEditAnnouncements" USING btree ("ownerId");--> statement-breakpoint
CREATE INDEX "artifactEditAnnouncements_artifactId_idx" ON "artifactEditAnnouncements" USING btree ("artifactId");