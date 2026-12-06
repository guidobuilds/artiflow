import { MigrationTargetError } from "./migration-target.ts";
import { runMigrations } from "./migrations.ts";

const ALLOW_REMOTE = process.env.ARTIFLOW_ALLOW_REMOTE_MIGRATE?.trim() === "1";

const connectionString = process.env.DATABASE_URL?.trim();
if (!connectionString) {
  throw new MigrationTargetError("DATABASE_URL is not set; configure the external PostgreSQL connection first.");
}

await runMigrations(connectionString, ALLOW_REMOTE);
const target = ALLOW_REMOTE ? "the configured database" : "the configured loopback database";
console.log(`[migrate] migrations applied to ${target}; already-applied migrations are tracked and skipped.`);
