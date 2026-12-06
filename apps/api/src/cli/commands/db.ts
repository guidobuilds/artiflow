import { parseCommandArgs, usageFailure } from "../core/args.ts";
import { composeBaseArgs } from "../core/compose.ts";
import type { CommandContext, CommandDef } from "../core/command.ts";
import { describeDatabaseUrl } from "../core/env-file.ts";
import { EXIT } from "../core/exit-codes.ts";
import { fail, ok, type Outcome } from "../core/outcome.ts";
import type { ComposeTarget } from "../core/target.ts";
import { dockerUnavailable, stepFailure } from "../ops/docker.ts";

const USAGE = "db migrate";
const HELP = `Apply the pending Drizzle migrations. With a direct target it runs the migrator in-process with
the same loopback guard as the migrate service; with a compose target it runs the migrate service.`;

const PREFIX = "arti db migrate";

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function directMigration(context: CommandContext): Promise<Outcome> {
  const env = context.target.kind === "direct" ? context.target.env : {};
  const url = env.DATABASE_URL?.trim();
  if (url === undefined || url === "") {
    return fail(
      EXIT.config,
      "config",
      `${PREFIX}: DATABASE_URL is not set; configure the external PostgreSQL connection first.`,
    );
  }
  const allowRemote = env.ARTIFLOW_ALLOW_REMOTE_MIGRATE?.trim() === "1";
  const { runMigrations, MigrationUnavailableError } = await import("../../adapters/postgres/db/migrations.ts");
  const { MigrationTargetError } = await import("../../adapters/postgres/db/migration-target.ts");
  try {
    await runMigrations(url, allowRemote);
  } catch (error) {
    if (error instanceof MigrationTargetError) {
      return fail(EXIT.config, "migration_target", `${PREFIX}: ${error.message}`);
    }
    if (error instanceof MigrationUnavailableError) {
      return fail(
        EXIT.unavailable,
        "database_unavailable",
        `${PREFIX}: the database ${describeDatabaseUrl(url)} is not reachable.`,
      );
    }
    return fail(EXIT.stepFailed, "migration_failed", `${PREFIX}: the migrations failed: ${describe(error)}`);
  }
  const label = allowRemote ? "the configured database" : "the configured loopback database";
  return ok({ database: describeDatabaseUrl(url), applied: true }, [
    `[migrate] migrations applied to ${label}; already-applied migrations are tracked and skipped.`,
  ]);
}

async function composeMigration(context: CommandContext, target: ComposeTarget): Promise<Outcome> {
  const result = await context.runner.run("docker", [...composeBaseArgs(target), "run", "--rm", "migrate"], {
    stdio: "inherit",
    cwd: target.projectDirectory,
  });
  if (result.code === 127) return dockerUnavailable(PREFIX);
  if (result.code !== 0) return stepFailure(PREFIX, "migrate", result.code);
  return ok({ target: "compose", applied: true }, ["migrations applied"]);
}

async function runMigrate(context: CommandContext, words: string[]): Promise<Outcome> {
  const parsed = parseCommandArgs(words, { maxPositionals: 0 });
  if (!parsed.ok) return usageFailure(USAGE);
  if (context.target.kind === "compose") return composeMigration(context, context.target);
  return directMigration(context);
}

export const dbCommands: CommandDef[] = [
  {
    path: ["db", "migrate"],
    usage: USAGE,
    help: HELP,
    targets: ["direct", "compose"],
    forward: false,
    run: runMigrate,
  },
];
