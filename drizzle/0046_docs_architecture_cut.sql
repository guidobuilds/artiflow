ALTER TABLE "documentV2SuggestionRequests" RENAME TO "documentReviewSuggestionRequests";--> statement-breakpoint
ALTER TABLE "documentV2ProtectionEvents" RENAME TO "documentProtectionEvents";--> statement-breakpoint
ALTER TABLE "documentV2Notifications" RENAME TO "documentNotifications";--> statement-breakpoint
ALTER TABLE "documentV2Suggestions" RENAME TO "documentReviewSuggestions";--> statement-breakpoint
ALTER TABLE "documentV2Requests" RENAME TO "documentRequests";--> statement-breakpoint
ALTER TABLE "documentV2Versions" RENAME TO "documentVersions";--> statement-breakpoint
ALTER INDEX "documentV2SuggestionRequests_artifactId_idx" RENAME TO "documentReviewSuggestionRequests_artifactId_idx";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestionRequests" RENAME CONSTRAINT "documentV2SuggestionRequests_artifactId_artifacts_id_fk" TO "documentReviewSuggestionRequests_artifactId_artifacts_id_fk";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestionRequests" RENAME CONSTRAINT "documentV2SuggestionRequests_requestKey_check" TO "documentReviewSuggestionRequests_requestKey_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestionRequests" RENAME CONSTRAINT "documentV2SuggestionRequests_requestDigest_hex_check" TO "documentReviewSuggestionRequests_requestDigest_hex_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestionRequests" RENAME CONSTRAINT "documentV2SuggestionRequests_verdict_check" TO "documentReviewSuggestionRequests_verdict_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestionRequests" RENAME CONSTRAINT "documentV2SuggestionRequests_suggestionIds_array_check" TO "documentReviewSuggestionRequests_suggestionIds_array_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestionRequests" RENAME CONSTRAINT "documentV2SuggestionRequests_authorKind_check" TO "documentReviewSuggestionRequests_authorKind_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestionRequests" RENAME CONSTRAINT "documentV2SuggestionRequests_surface_check" TO "documentReviewSuggestionRequests_surface_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestionRequests" RENAME CONSTRAINT "documentV2SuggestionRequests_sessionId_check" TO "documentReviewSuggestionRequests_sessionId_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestionRequests" RENAME CONSTRAINT "documentV2SuggestionRequests_incarnation_check" TO "documentReviewSuggestionRequests_incarnation_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestionRequests" RENAME CONSTRAINT "documentV2SuggestionRequests_result_object_check" TO "documentReviewSuggestionRequests_result_object_check";--> statement-breakpoint
ALTER INDEX "documentV2ProtectionEvents_artifactId_createdAt_idx" RENAME TO "documentProtectionEvents_artifactId_createdAt_idx";--> statement-breakpoint
ALTER TABLE "documentProtectionEvents" RENAME CONSTRAINT "documentV2ProtectionEvents_artifactId_artifacts_id_fk" TO "documentProtectionEvents_artifactId_artifacts_id_fk";--> statement-breakpoint
ALTER TABLE "documentProtectionEvents" RENAME CONSTRAINT "documentV2ProtectionEvents_tabId_check" TO "documentProtectionEvents_tabId_check";--> statement-breakpoint
ALTER TABLE "documentProtectionEvents" RENAME CONSTRAINT "documentV2ProtectionEvents_nodeId_check" TO "documentProtectionEvents_nodeId_check";--> statement-breakpoint
ALTER TABLE "documentProtectionEvents" RENAME CONSTRAINT "documentV2ProtectionEvents_action_check" TO "documentProtectionEvents_action_check";--> statement-breakpoint
ALTER TABLE "documentProtectionEvents" RENAME CONSTRAINT "documentV2ProtectionEvents_authorKind_check" TO "documentProtectionEvents_authorKind_check";--> statement-breakpoint
ALTER TABLE "documentProtectionEvents" RENAME CONSTRAINT "documentV2ProtectionEvents_surface_check" TO "documentProtectionEvents_surface_check";--> statement-breakpoint
ALTER TABLE "documentProtectionEvents" RENAME CONSTRAINT "documentV2ProtectionEvents_sessionId_check" TO "documentProtectionEvents_sessionId_check";--> statement-breakpoint
ALTER TABLE "documentProtectionEvents" RENAME CONSTRAINT "documentV2ProtectionEvents_incarnation_check" TO "documentProtectionEvents_incarnation_check";--> statement-breakpoint
ALTER INDEX "documentV2Notifications_recipientId_dedupeKey_unique" RENAME TO "documentNotifications_recipientId_dedupeKey_unique";--> statement-breakpoint
ALTER INDEX "documentV2Notifications_recipientId_createdAt_idx" RENAME TO "documentNotifications_recipientId_createdAt_idx";--> statement-breakpoint
ALTER INDEX "documentV2Notifications_artifactId_idx" RENAME TO "documentNotifications_artifactId_idx";--> statement-breakpoint
ALTER TABLE "documentNotifications" RENAME CONSTRAINT "documentV2Notifications_recipientId_user_id_fk" TO "documentNotifications_recipientId_user_id_fk";--> statement-breakpoint
ALTER TABLE "documentNotifications" RENAME CONSTRAINT "documentV2Notifications_artifactId_artifacts_id_fk" TO "documentNotifications_artifactId_artifacts_id_fk";--> statement-breakpoint
ALTER TABLE "documentNotifications" RENAME CONSTRAINT "documentV2Notifications_actorId_user_id_fk" TO "documentNotifications_actorId_user_id_fk";--> statement-breakpoint
ALTER TABLE "documentNotifications" RENAME CONSTRAINT "documentV2Notifications_kind_check" TO "documentNotifications_kind_check";--> statement-breakpoint
ALTER TABLE "documentNotifications" RENAME CONSTRAINT "documentV2Notifications_surface_check" TO "documentNotifications_surface_check";--> statement-breakpoint
ALTER TABLE "documentNotifications" RENAME CONSTRAINT "documentV2Notifications_actorKind_check" TO "documentNotifications_actorKind_check";--> statement-breakpoint
ALTER TABLE "documentNotifications" RENAME CONSTRAINT "documentV2Notifications_interventionKey_check" TO "documentNotifications_interventionKey_check";--> statement-breakpoint
ALTER TABLE "documentNotifications" RENAME CONSTRAINT "documentV2Notifications_dedupeKey_hex_check" TO "documentNotifications_dedupeKey_hex_check";--> statement-breakpoint
ALTER TABLE "documentNotifications" RENAME CONSTRAINT "documentV2Notifications_target_object_check" TO "documentNotifications_target_object_check";--> statement-breakpoint
ALTER TABLE "documentNotifications" RENAME CONSTRAINT "documentV2Notifications_target_ids_check" TO "documentNotifications_target_ids_check";--> statement-breakpoint
ALTER INDEX "documentV2Suggestions_artifactId_tabId_status_idx" RENAME TO "documentReviewSuggestions_artifactId_tabId_status_idx";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestions" RENAME CONSTRAINT "documentV2Suggestions_artifactId_artifacts_id_fk" TO "documentReviewSuggestions_artifactId_artifacts_id_fk";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestions" RENAME CONSTRAINT "documentV2Suggestions_id_check" TO "documentReviewSuggestions_id_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestions" RENAME CONSTRAINT "documentV2Suggestions_tabId_check" TO "documentReviewSuggestions_tabId_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestions" RENAME CONSTRAINT "documentV2Suggestions_status_check" TO "documentReviewSuggestions_status_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestions" RENAME CONSTRAINT "documentV2Suggestions_authorKind_check" TO "documentReviewSuggestions_authorKind_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestions" RENAME CONSTRAINT "documentV2Suggestions_surface_check" TO "documentReviewSuggestions_surface_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestions" RENAME CONSTRAINT "documentV2Suggestions_sessionId_check" TO "documentReviewSuggestions_sessionId_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestions" RENAME CONSTRAINT "documentV2Suggestions_incarnation_check" TO "documentReviewSuggestions_incarnation_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestions" RENAME CONSTRAINT "documentV2Suggestions_baseSeq_check" TO "documentReviewSuggestions_baseSeq_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestions" RENAME CONSTRAINT "documentV2Suggestions_baseDigest_hex_check" TO "documentReviewSuggestions_baseDigest_hex_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestions" RENAME CONSTRAINT "documentV2Suggestions_asOf_hex_check" TO "documentReviewSuggestions_asOf_hex_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestions" RENAME CONSTRAINT "documentV2Suggestions_category_check" TO "documentReviewSuggestions_category_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestions" RENAME CONSTRAINT "documentV2Suggestions_intervention_check" TO "documentReviewSuggestions_intervention_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestions" RENAME CONSTRAINT "documentV2Suggestions_members_array_check" TO "documentReviewSuggestions_members_array_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestions" RENAME CONSTRAINT "documentV2Suggestions_operations_array_check" TO "documentReviewSuggestions_operations_array_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestions" RENAME CONSTRAINT "documentV2Suggestions_original_array_check" TO "documentReviewSuggestions_original_array_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestions" RENAME CONSTRAINT "documentV2Suggestions_proposed_array_check" TO "documentReviewSuggestions_proposed_array_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestions" RENAME CONSTRAINT "documentV2Suggestions_sectionNodeId_check" TO "documentReviewSuggestions_sectionNodeId_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestions" RENAME CONSTRAINT "documentV2Suggestions_anchorNodeId_check" TO "documentReviewSuggestions_anchorNodeId_check";--> statement-breakpoint
ALTER TABLE "documentReviewSuggestions" RENAME CONSTRAINT "documentV2Suggestions_decision_check" TO "documentReviewSuggestions_decision_check";--> statement-breakpoint
ALTER INDEX "documentV2Requests_artifactId_idx" RENAME TO "documentRequests_artifactId_idx";--> statement-breakpoint
ALTER TABLE "documentRequests" RENAME CONSTRAINT "documentV2Requests_artifactId_artifacts_id_fk" TO "documentRequests_artifactId_artifacts_id_fk";--> statement-breakpoint
ALTER TABLE "documentRequests" RENAME CONSTRAINT "documentV2Requests_requestKey_check" TO "documentRequests_requestKey_check";--> statement-breakpoint
ALTER TABLE "documentRequests" RENAME CONSTRAINT "documentV2Requests_requestDigest_hex_check" TO "documentRequests_requestDigest_hex_check";--> statement-breakpoint
ALTER TABLE "documentRequests" RENAME CONSTRAINT "documentV2Requests_authorKind_check" TO "documentRequests_authorKind_check";--> statement-breakpoint
ALTER TABLE "documentRequests" RENAME CONSTRAINT "documentV2Requests_surface_check" TO "documentRequests_surface_check";--> statement-breakpoint
ALTER TABLE "documentRequests" RENAME CONSTRAINT "documentV2Requests_sessionId_check" TO "documentRequests_sessionId_check";--> statement-breakpoint
ALTER TABLE "documentRequests" RENAME CONSTRAINT "documentV2Requests_incarnation_check" TO "documentRequests_incarnation_check";--> statement-breakpoint
ALTER TABLE "documentRequests" RENAME CONSTRAINT "documentV2Requests_transactionIds_array_check" TO "documentRequests_transactionIds_array_check";--> statement-breakpoint
ALTER TABLE "documentRequests" RENAME CONSTRAINT "documentV2Requests_result_object_check" TO "documentRequests_result_object_check";--> statement-breakpoint
ALTER INDEX "documentV2Versions_versionId_tabId_unique" RENAME TO "documentVersions_versionId_tabId_unique";--> statement-breakpoint
ALTER INDEX "documentV2Versions_artifactId_createdAt_idx" RENAME TO "documentVersions_artifactId_createdAt_idx";--> statement-breakpoint
ALTER TABLE "documentVersions" RENAME CONSTRAINT "documentV2Versions_artifactId_artifacts_id_fk" TO "documentVersions_artifactId_artifacts_id_fk";--> statement-breakpoint
ALTER TABLE "documentVersions" RENAME CONSTRAINT "documentV2Versions_kind_check" TO "documentVersions_kind_check";--> statement-breakpoint
ALTER TABLE "documentVersions" RENAME CONSTRAINT "documentV2Versions_action_check" TO "documentVersions_action_check";--> statement-breakpoint
ALTER TABLE "documentVersions" RENAME CONSTRAINT "documentV2Versions_name_check" TO "documentVersions_name_check";--> statement-breakpoint
ALTER TABLE "documentVersions" RENAME CONSTRAINT "documentV2Versions_tabId_check" TO "documentVersions_tabId_check";--> statement-breakpoint
ALTER TABLE "documentVersions" RENAME CONSTRAINT "documentV2Versions_seq_check" TO "documentVersions_seq_check";--> statement-breakpoint
ALTER TABLE "documentVersions" RENAME CONSTRAINT "documentV2Versions_state_doc_check" TO "documentVersions_state_doc_check";--> statement-breakpoint
ALTER TABLE "documentVersions" RENAME CONSTRAINT "documentV2Versions_anchors_array_check" TO "documentVersions_anchors_array_check";--> statement-breakpoint
ALTER TABLE "documentVersions" RENAME CONSTRAINT "documentV2Versions_anchorMap_object_check" TO "documentVersions_anchorMap_object_check";--> statement-breakpoint
ALTER TABLE "documentVersions" RENAME CONSTRAINT "documentV2Versions_authorKind_check" TO "documentVersions_authorKind_check";--> statement-breakpoint
ALTER TABLE "documentVersions" RENAME CONSTRAINT "documentV2Versions_surface_check" TO "documentVersions_surface_check";--> statement-breakpoint
ALTER TABLE "documentVersions" RENAME CONSTRAINT "documentV2Versions_sessionId_check" TO "documentVersions_sessionId_check";--> statement-breakpoint
ALTER TABLE "documentVersions" RENAME CONSTRAINT "documentV2Versions_incarnation_check" TO "documentVersions_incarnation_check";--> statement-breakpoint
ALTER TABLE "documentVersions" RENAME CONSTRAINT "documentV2Versions_restoredFrom_check" TO "documentVersions_restoredFrom_check";--> statement-breakpoint
DROP TABLE "documentConversionMaps";--> statement-breakpoint
ALTER TABLE "artifacts" DROP CONSTRAINT "artifacts_kind_check";--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_kind_check" CHECK ("kind" in ('html', 'doc', 'canvas', 'deck', 'markdown')) NOT VALID;--> statement-breakpoint
CREATE FUNCTION "artifacts_kind_write_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."kind" NOT IN ('html', 'doc', 'canvas', 'deck') THEN
    IF TG_OP = 'UPDATE' AND OLD."kind" NOT IN ('html', 'doc', 'canvas', 'deck') AND NEW."kind" IS NOT DISTINCT FROM OLD."kind" THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'artifacts_kind_check' USING ERRCODE = '23514', CONSTRAINT = 'artifacts_kind_check', TABLE = 'artifacts';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."kind" NOT IN ('html', 'doc', 'canvas', 'deck') AND NEW."kind" <> OLD."kind" THEN
    RAISE EXCEPTION 'artifacts_kind_check' USING ERRCODE = '23514', CONSTRAINT = 'artifacts_kind_check', TABLE = 'artifacts';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "artifacts_kind_write_guard" BEFORE INSERT OR UPDATE ON "artifacts" FOR EACH ROW EXECUTE FUNCTION "artifacts_kind_write_guard"();--> statement-breakpoint
ALTER TABLE "artifactRevisions" ALTER COLUMN "formatVersion" SET DEFAULT 2;--> statement-breakpoint
ALTER TABLE "documentDrafts" ALTER COLUMN "formatVersion" SET DEFAULT 2;--> statement-breakpoint
ALTER TABLE "generationSessions" DROP CONSTRAINT "generationSessions_kind_check";--> statement-breakpoint
ALTER TABLE "generationBatches" DROP CONSTRAINT "generationBatches_kind_check";--> statement-breakpoint
ALTER TABLE "artifactEditAnnouncements" DROP CONSTRAINT "artifactEditAnnouncements_kind_check";--> statement-breakpoint
ALTER TABLE "generationSessions" ADD CONSTRAINT "generationSessions_kind_check" CHECK ("kind" in ('doc', 'canvas')) NOT VALID;--> statement-breakpoint
ALTER TABLE "generationBatches" ADD CONSTRAINT "generationBatches_kind_check" CHECK ("kind" in ('doc', 'canvas')) NOT VALID;--> statement-breakpoint
ALTER TABLE "artifactEditAnnouncements" ADD CONSTRAINT "artifactEditAnnouncements_kind_check" CHECK ("kind" in ('doc', 'canvas')) NOT VALID;--> statement-breakpoint
ALTER TABLE "artifactComments" DROP CONSTRAINT "artifactComments_anchor_kind_check";--> statement-breakpoint
UPDATE "artifactComments" SET "anchor" = jsonb_set("anchor", '{kind}', '"doc"') WHERE "anchor" ->> 'kind' = 'doc-v2';--> statement-breakpoint
ALTER TABLE "artifactComments" ADD CONSTRAINT "artifactComments_anchor_kind_check" CHECK ("anchor" is null or "anchor" ->> 'kind' in ('doc', 'element', 'page-point', 'board-point', 'slide-point', 'artboard-point', 'interior-point', 'text-range', 'block')) NOT VALID;--> statement-breakpoint
CREATE FUNCTION "artifactComments_anchor_kind_write_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  new_kind text := NEW."anchor" ->> 'kind';
  old_kind text := CASE WHEN TG_OP = 'UPDATE' THEN OLD."anchor" ->> 'kind' ELSE NULL END;
BEGIN
  IF NEW."anchor" IS NULL THEN
    RETURN NEW;
  END IF;
  IF new_kind IN ('doc', 'element', 'page-point', 'board-point', 'slide-point', 'artboard-point', 'interior-point') THEN
    IF TG_OP = 'UPDATE' AND old_kind IS NOT NULL AND old_kind NOT IN ('doc', 'element', 'page-point', 'board-point', 'slide-point', 'artboard-point', 'interior-point') AND new_kind <> old_kind THEN
      RAISE EXCEPTION 'artifactComments_anchor_kind_check' USING ERRCODE = '23514', CONSTRAINT = 'artifactComments_anchor_kind_check', TABLE = 'artifactComments';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND old_kind IS NOT NULL AND new_kind IS NOT DISTINCT FROM old_kind THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'artifactComments_anchor_kind_check' USING ERRCODE = '23514', CONSTRAINT = 'artifactComments_anchor_kind_check', TABLE = 'artifactComments';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "artifactComments_anchor_kind_write_guard" BEFORE INSERT OR UPDATE ON "artifactComments" FOR EACH ROW EXECUTE FUNCTION "artifactComments_anchor_kind_write_guard"();--> statement-breakpoint
ALTER TABLE "documentOperations" DROP CONSTRAINT "documentOperations_ops_log_check";--> statement-breakpoint
ALTER TABLE "documentOperations" DROP CONSTRAINT "documentOperations_doc_v2_provenance_check";--> statement-breakpoint
UPDATE "documentOperations" SET "ops" = jsonb_set("ops", '{opFormat}', '"doc"') WHERE jsonb_typeof("ops") = 'object' AND "ops" ->> 'opFormat' = 'doc-v2';--> statement-breakpoint
ALTER TABLE "documentOperations" ADD CONSTRAINT "documentOperations_ops_log_check" CHECK (jsonb_typeof("ops") = 'array' or (jsonb_typeof("ops") = 'object' and coalesce("ops" ->> 'opFormat', '') = 'doc' and coalesce("ops" ->> 'schemaVersion', '') = '1' and coalesce(jsonb_typeof("ops" -> 'ops'), '') = 'array'));--> statement-breakpoint
ALTER TABLE "documentOperations" ADD CONSTRAINT "documentOperations_doc_provenance_check" CHECK (not (jsonb_typeof("ops") = 'object' and coalesce("ops" ->> 'opFormat', '') = 'doc') or ("surface" is not null and "transactionId" is not null and "sessionId" is not null and "incarnation" is not null and "payloadDigest" is not null));
