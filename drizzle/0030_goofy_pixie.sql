ALTER TABLE "artifactComments" ADD COLUMN "tabId" text;--> statement-breakpoint
CREATE INDEX "artifactComments_artifactId_tabId_idx" ON "artifactComments" USING btree ("artifactId","tabId");--> statement-breakpoint
ALTER TABLE "artifactComments" ADD CONSTRAINT "artifactComments_tabId_check" CHECK ("tabId" ~ '^[a-z0-9][a-z0-9_-]{0,31}$');--> statement-breakpoint
ALTER TABLE "artifactComments" ADD CONSTRAINT "artifactComments_reply_tab_check" CHECK ("parentId" is null or "tabId" is null);