import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

import { assertMigrationTarget } from "./migration-target.ts";

export const MIGRATIONS_FOLDER = join(dirname(fileURLToPath(import.meta.url)), "../../../../../../drizzle");

export class MigrationUnavailableError extends Error {
  override name = "MigrationUnavailableError";
}

function unavailable(): never {
  throw new MigrationUnavailableError("the configured database is not reachable.");
}

export async function runMigrations(connectionString: string, allowRemote: boolean): Promise<void> {
  assertMigrationTarget(connectionString, allowRemote);
  const pool = new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 5000,
    application_name: "artiflow-local-migrate",
  });
  try {
    try {
      await pool.query("select 1");
    } catch {
      unavailable();
    }
    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    await pool.end().catch(() => undefined);
  }
}
