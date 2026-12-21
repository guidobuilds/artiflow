import { readFileSync } from "node:fs";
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

export type PendingMigration = { idx: number; tag: string };

export type MigrationReadiness = {
  total: number;
  applied: number;
  pending: PendingMigration[];
  ordered: boolean;
};

export class PendingMigrationsError extends Error {
  override name = "PendingMigrationsError";
  readonly readiness: MigrationReadiness;

  constructor(readiness: MigrationReadiness) {
    const tags = readiness.pending.map((entry) => entry.tag).join(", ");
    super(
      `database has ${readiness.pending.length} pending migration(s) before serving traffic: ${tags}; ` +
        "apply them in order with `bun run db:migrate` before starting the api.",
    );
    this.readiness = readiness;
  }
}

type QueryClient = { query: (text: string) => Promise<{ rows: Array<{ count?: unknown }> }> };

export async function migrationReadiness(
  pool: QueryClient,
  migrationsFolder: string = MIGRATIONS_FOLDER,
): Promise<MigrationReadiness> {
  const journal = JSON.parse(readFileSync(join(migrationsFolder, "meta/_journal.json"), "utf8")) as {
    entries?: Array<{ idx?: unknown; tag?: unknown }>;
  };
  const raw = Array.isArray(journal.entries) ? journal.entries : [];
  const entries = raw.map((entry, position) => ({
    idx: typeof entry.idx === "number" ? entry.idx : position,
    tag: typeof entry.tag === "string" ? entry.tag : `entry_${position}`,
  }));
  const ordered = entries.every((entry, position) => entry.idx === position);
  let applied = 0;
  try {
    const result = await pool.query("select count(*)::int as count from drizzle.__drizzle_migrations");
    applied = Number(result.rows[0]?.count ?? 0);
  } catch {
    applied = 0;
  }
  const pending = entries.slice(Math.max(0, applied)).map((entry) => ({ idx: entry.idx, tag: entry.tag }));
  return { total: entries.length, applied, pending, ordered };
}

export async function assertMigrationsReady(
  pool: QueryClient,
  migrationsFolder: string = MIGRATIONS_FOLDER,
): Promise<MigrationReadiness> {
  const readiness = await migrationReadiness(pool, migrationsFolder);
  if (!readiness.ordered) throw new Error("the migration journal indices are not contiguous and ordered.");
  if (readiness.pending.length > 0) throw new PendingMigrationsError(readiness);
  return readiness;
}
