ALTER TABLE "artifactRevisions" ADD CONSTRAINT "artifactRevisions_formatVersion_allowlist_check" CHECK ("formatVersion" in (1, 2));--> statement-breakpoint
ALTER TABLE "documentDrafts" ADD CONSTRAINT "documentDrafts_formatVersion_allowlist_check" CHECK ("formatVersion" in (1, 2));--> statement-breakpoint
ALTER TABLE "documentDrafts" ADD CONSTRAINT "documentDrafts_kind_doc_check" CHECK (("state" ->> 'kind') is null or (("state" ->> 'kind') = 'doc' and "formatVersion" = 2));--> statement-breakpoint
ALTER TABLE "documentOperations" ADD CONSTRAINT "documentOperations_ops_log_check" CHECK (jsonb_typeof("ops") = 'array' or (jsonb_typeof("ops") = 'object' and "ops" ->> 'opFormat' = 'doc-v2' and "ops" ->> 'schemaVersion' = '1' and jsonb_typeof("ops" -> 'ops') = 'array'));
