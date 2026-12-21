ALTER TABLE "artifactPublicLinks" ADD COLUMN "tabs" jsonb;--> statement-breakpoint
ALTER TABLE "artifactPublicLinks" ADD COLUMN "pinnedRevisions" jsonb;--> statement-breakpoint
ALTER TABLE "artifactPublicLinks" ADD COLUMN "pinnedTitle" text;--> statement-breakpoint
ALTER TABLE "artifactPublicLinks" ADD COLUMN "downloads" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "artifactPublicLinks" ADD COLUMN "showGeneration" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "artifactPublicLinks" ADD CONSTRAINT "artifactPublicLinks_tabs_array_check" CHECK ("tabs" is null or jsonb_typeof("tabs") = 'array');--> statement-breakpoint
ALTER TABLE "artifactPublicLinks" ADD CONSTRAINT "artifactPublicLinks_pinnedRevisions_object_check" CHECK ("pinnedRevisions" is null or jsonb_typeof("pinnedRevisions") = 'object');
