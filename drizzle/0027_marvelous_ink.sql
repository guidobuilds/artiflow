DROP INDEX "documentSuggestions_artifactId_status_idx";--> statement-breakpoint
ALTER TABLE "documentSuggestions" ADD COLUMN "tabId" text DEFAULT 'main' NOT NULL;--> statement-breakpoint
CREATE INDEX "documentSuggestions_artifactId_tabId_status_idx" ON "documentSuggestions" USING btree ("artifactId","tabId","status");