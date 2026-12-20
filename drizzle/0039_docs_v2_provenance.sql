ALTER TABLE "documentDrafts" ADD COLUMN "provenance" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "documentDrafts" ADD CONSTRAINT "documentDrafts_provenance_object_check" CHECK (jsonb_typeof("provenance") = 'object');
