import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { parseCommandArgs, usageFailure } from "../core/args.ts";
import { apiContainerId, composeBaseArgs } from "../core/compose.ts";
import type { CommandContext, CommandDef } from "../core/command.ts";
import { describeDatabaseUrl } from "../core/env-file.ts";
import { EXIT } from "../core/exit-codes.ts";
import { fail, ok, type Outcome } from "../core/outcome.ts";
import type { Runner } from "../core/runner.ts";
import type { ComposeTarget, DirectTarget } from "../core/target.ts";

const USAGE = "doctor";
const HELP = `Check the configuration, the database, the pending migrations and the storage driver, or
the docker daemon, the env and compose files and the api container health with a compose target.
Print one line per check and exit non-zero when a check fails.`;

type CheckStatus = "ok" | "fail" | "skip";

type Check = { name: string; status: CheckStatus; detail: string };

type Journal = { entries?: unknown[] };

const JOURNAL = join(dirname(fileURLToPath(import.meta.url)), "../../../../../drizzle/meta/_journal.json");

function journalPath(cwd: string): string | null {
  if (existsSync(JOURNAL)) return JOURNAL;
  const local = join(cwd, "drizzle", "meta", "_journal.json");
  return existsSync(local) ? local : null;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function lineOf(check: Check): string {
  return `${check.status.padEnd(4)} ${check.name}  ${check.detail}`;
}

function finish(context: CommandContext, checks: Check[]): Outcome {
  const failed = checks.filter((check) => check.status === "fail");
  if (failed.length === 0) return ok({ checks }, checks.map(lineOf));
  if (!context.json) {
    for (const check of checks) context.io.stdout(lineOf(check));
  }
  const summary = failed.map((check) => `${check.name}: ${check.detail}`).join("; ");
  return fail(EXIT.unavailable, "doctor_failed", `arti doctor: ${summary}`, { checks });
}

function journalEntries(cwd: string): number | null {
  const path = journalPath(cwd);
  if (path === null) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Journal;
    if (!Array.isArray(parsed.entries)) return null;
    return parsed.entries.length;
  } catch {
    return null;
  }
}

async function directOutcome(context: CommandContext, target: DirectTarget): Promise<Outcome> {
  const { ConfigError, loadConfig } = await import("../../config.ts");
  let config;
  try {
    config = loadConfig(target.env);
  } catch (error) {
    if (error instanceof ConfigError) {
      return fail(EXIT.config, "config_invalid", `arti doctor: configuration is invalid: ${error.message}`);
    }
    return fail(EXIT.config, "config_invalid", `arti doctor: configuration is invalid: ${describe(error)}`);
  }

  const checks: Check[] = [{ name: "configuration", status: "ok", detail: "valid" }];
  const { createDatabase } = await import("../../adapters/postgres/db/client.ts");
  let database: Awaited<ReturnType<typeof createDatabase>> | null = null;
  let databaseOk = false;

  try {
    database = createDatabase(config.databaseUrl);
    await database.check();
    databaseOk = true;
    checks.push({ name: "database", status: "ok", detail: describeDatabaseUrl(config.databaseUrl) });
  } catch {
    checks.push({ name: "database", status: "fail", detail: "unreachable" });
  }

  const total = journalEntries(target.cwd);
  if (!databaseOk) {
    checks.push({ name: "migrations", status: "skip", detail: "database unavailable" });
  } else if (total === null) {
    checks.push({ name: "migrations", status: "skip", detail: "journal not found" });
  } else {
    try {
      const { migrationReadiness } = await import("../../adapters/postgres/db/migrations.ts");
      const readiness = await migrationReadiness(database!.pool);
      if (!readiness.ordered) {
        checks.push({ name: "migrations", status: "fail", detail: "journal order is not contiguous" });
      } else if (readiness.pending.length > 0) {
        checks.push({
          name: "migrations",
          status: "fail",
          detail: `${readiness.pending.length} pending in order: ${readiness.pending.map((entry) => entry.tag).join(", ")}`,
        });
      } else {
        checks.push({
          name: "migrations",
          status: "ok",
          detail: `${readiness.applied} of ${readiness.total} applied`,
        });
      }
    } catch {
      checks.push({ name: "migrations", status: "fail", detail: "the migrations table is missing" });
    }
  }
  await database?.close().catch(() => undefined);

  const { createStorageBackend } = await import("../../adapters/storage/select.ts");
  let backend: ReturnType<typeof createStorageBackend> | null = null;
  try {
    backend = createStorageBackend(config.storage);
    await backend.store.health();
    checks.push({ name: "storage", status: "ok", detail: config.storage.driver });
  } catch {
    checks.push({ name: "storage", status: "fail", detail: "unreachable" });
  } finally {
    backend?.close();
  }

  return finish(context, checks);
}

async function dockerCheck(runner: Runner, target: ComposeTarget): Promise<Check> {
  const result = await runner.run("docker", ["version"], { stdio: "capture", cwd: target.projectDirectory });
  if (result.code === 127) return { name: "docker", status: "fail", detail: "docker is not available on this host" };
  if (result.code !== 0) return { name: "docker", status: "fail", detail: "docker version failed" };
  return { name: "docker", status: "ok", detail: "available" };
}

function filesCheck(target: ComposeTarget): Check {
  const files = [target.envFile, ...target.composeFiles];
  const missing = files.filter((file) => !existsSync(file));
  if (missing.length > 0) return { name: "files", status: "fail", detail: `missing ${missing.join(", ")}` };
  return { name: "files", status: "ok", detail: `${files.length} files present` };
}

type ApiState = { Status?: string; Health?: { Status?: string } };

function apiStateOf(stdout: string): ApiState | null {
  try {
    const parsed = JSON.parse(stdout) as { State?: ApiState }[];
    return parsed[0]?.State ?? null;
  } catch {
    return null;
  }
}

async function apiChecks(runner: Runner, target: ComposeTarget): Promise<{ checks: Check[]; running: boolean }> {
  const id = await apiContainerId(target, runner);
  if (id === null) return { checks: [{ name: "api", status: "fail", detail: "not running" }], running: false };
  const inspected = await runner.run("docker", ["inspect", id], {
    stdio: "capture",
    cwd: target.projectDirectory,
  });
  const state = apiStateOf(inspected.stdout);
  if (state === null) {
    return { checks: [{ name: "api", status: "fail", detail: "could not inspect the api container" }], running: false };
  }
  if (state.Status !== "running") {
    return { checks: [{ name: "api", status: "fail", detail: `status ${state.Status ?? "unknown"}` }], running: false };
  }
  if (state.Health !== undefined && state.Health.Status !== "healthy") {
    return {
      checks: [{ name: "api", status: "fail", detail: `health ${state.Health.Status ?? "unknown"}` }],
      running: true,
    };
  }
  return {
    checks: [{ name: "api", status: "ok", detail: state.Health === undefined ? "running" : "running and healthy" }],
    running: true,
  };
}

async function containerChecks(runner: Runner, target: ComposeTarget): Promise<Check[]> {
  const result = await runner.run(
    "docker",
    [...composeBaseArgs(target), "exec", "-T", "api", "arti", "doctor", "--json", "--target", "direct"],
    { stdio: "capture", cwd: target.projectDirectory },
  );
  try {
    const envelope = JSON.parse(result.stdout) as {
      result?: { checks?: Check[] };
      error?: { details?: { checks?: Check[] } };
    };
    const checks = envelope.result?.checks ?? envelope.error?.details?.checks;
    if (Array.isArray(checks)) return checks;
  } catch {
    return [{ name: "container", status: "fail", detail: "the api container did not return a doctor report" }];
  }
  return [{ name: "container", status: "fail", detail: "the api container did not return a doctor report" }];
}

async function composeOutcome(context: CommandContext, target: ComposeTarget): Promise<Outcome> {
  const checks: Check[] = [];
  checks.push(await dockerCheck(context.runner, target));
  checks.push(filesCheck(target));
  const api = await apiChecks(context.runner, target);
  checks.push(...api.checks);
  if (api.running) checks.push(...(await containerChecks(context.runner, target)));
  return finish(context, checks);
}

async function runDoctor(context: CommandContext, words: string[]): Promise<Outcome> {
  const parsed = parseCommandArgs(words, {});
  if (!parsed.ok) return usageFailure(USAGE);
  if (context.target.kind === "direct") return directOutcome(context, context.target);
  return composeOutcome(context, context.target);
}

export const doctorCommands: CommandDef[] = [
  {
    path: ["doctor"],
    usage: USAGE,
    help: HELP,
    targets: ["direct", "compose"],
    forward: false,
    run: runDoctor,
  },
];
