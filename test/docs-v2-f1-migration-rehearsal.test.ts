import assert from "node:assert/strict";
import { test } from "node:test";

import { runDocsV2F1Rehearsal } from "./helpers/docs-v2-f1-rehearsal.ts";

const DATABASE_URL = process.env.DATABASE_URL ?? "";
const S3_ENDPOINT = process.env.ARTIFLOW_S3_ENDPOINT ?? "";
const SKIP =
  DATABASE_URL === "" || S3_ENDPOINT === ""
    ? "DATABASE_URL and ARTIFLOW_S3_ENDPOINT are required for the disposable Postgres and S3 rehearsal"
    : false;

test(
  "F1 rehearses v1 to v2 conversion, isolated failures, replay, rollback, dual readers, migration order and legacy provenance on disposable services",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const report = await runDocsV2F1Rehearsal({
      databaseUrl: DATABASE_URL,
      env: process.env,
    });
    assert.equal(report.ok, true);
    const checks = report.checks as Record<string, Record<string, unknown>>;
    assert.deepEqual(checks.migrations?.pendingBeforeOrder, [
      "0039_docs_v2_provenance",
      "0040_docs_v2_tab_trash",
      "0041_docs_v2_comments",
      "0042_docs_v2_history",
      "0043_docs_v2_suggestions",
      "0044_docs_v2_delivery_names",
      "0045_docs_v2_notifications",
    ]);
    assert.equal(checks.migrations?.appliedAfter, 46);
    assert.equal(checks.conversion?.status, "cut");
    assert.equal(checks.conversion?.permissionsEqual, true);
    assert.equal(checks.conversion?.linksEqual, true);
    assert.equal(checks.conversion?.suggestionsEqual, true);
    assert.equal(checks.rollback?.status, "rolled_back");
    assert.equal(checks.rollback?.commentsRestored, 2);
    assert.equal(checks.rollback?.v1SaveAfterRollback !== undefined, true);
    assert.equal(checks.legacyV2Provenance?.needsReview, true);
    assert.equal(checks.legacyV2Provenance?.publishable, false);
    assert.equal(checks.legacyV2Provenance?.sanitizedPublishable, true);
    assert.equal(report.cleanup.databaseDropped, true);
    assert.equal(report.cleanup.bucketDisposed, true);
  },
);
