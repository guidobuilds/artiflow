import { writeFileSync } from "node:fs";

import { runDocsV2F1Rehearsal } from "../test/helpers/docs-v2-f1-rehearsal.ts";

const args = process.argv.slice(2);
const json = args.includes("--json");
const outputIndex = args.indexOf("--output");
const outputPath = outputIndex === -1 ? null : args[outputIndex + 1];
if (outputIndex !== -1 && (outputPath === undefined || outputPath.startsWith("--"))) {
  console.error("usage: node --env-file=.env.local scripts/rehearse-docs-v2-migration.ts [--json] [--output <path>]");
  process.exit(2);
}
const databaseUrl = (process.env.DATABASE_URL ?? "").trim();
if (databaseUrl === "") {
  console.error("DATABASE_URL is required; run with --env-file=.env.local against disposable loopback services");
  process.exit(2);
}
try {
  const report = await runDocsV2F1Rehearsal({ databaseUrl, env: process.env, s3Mode: "ephemeral-garage" });
  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (outputPath !== null) writeFileSync(outputPath, text, "utf8");
  if (json) process.stdout.write(text);
  else {
    const checks = report.checks as Record<string, Record<string, unknown>>;
    console.log("docs-v2 F1 rehearsal: ok (disposable Postgres + S3 cleaned up)");
    console.log(`migrations: pending order before update ${JSON.stringify(checks.migrations?.pendingBeforeOrder)}`);
    console.log(`conversion: ${String(checks.conversion?.status)}; rollback: ${String(checks.rollback?.status)}`);
    console.log(`isolated failures: ${JSON.stringify(checks.isolatedFailures)}`);
    console.log(`legacy v2 provenance: ${JSON.stringify(checks.legacyV2Provenance)}`);
    if (outputPath !== null) console.log(`evidence written to ${outputPath}`);
  }
} catch (error) {
  console.error(`docs-v2 F1 rehearsal failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
