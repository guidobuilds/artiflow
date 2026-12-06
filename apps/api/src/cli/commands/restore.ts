import { statSync } from "node:fs";
import { resolve } from "node:path";

import { parseCommandArgs, usageFailure } from "../core/args.ts";
import { composeBaseArgs } from "../core/compose.ts";
import type { CommandContext, CommandDef } from "../core/command.ts";
import { confirm, notConfirmedOutcome } from "../core/confirm.ts";
import { describeDatabaseUrl } from "../core/env-file.ts";
import { EXIT } from "../core/exit-codes.ts";
import { fail, ok, type Outcome } from "../core/outcome.ts";
import type { ComposeTarget } from "../core/target.ts";
import {
  docker,
  dockerUnavailable,
  findApiContainer,
  inspectImage,
  inspectNetwork,
  processEnv,
  stepFailure,
} from "../ops/docker.ts";
import { apiInspect, databaseIdentity, libpqEnv, pgContainerArgs, resolveClientImage } from "../ops/postgres.ts";
import { resolveStorageDriver } from "../ops/storage.ts";

const USAGE = "restore DUMP [--storage TAR] [--clean] [--yes]";
const HELP = `Restore a dump into an empty database, or into an existing one with --clean. It stops api, runs
pg_restore, optionally extracts the storage archive, runs the migrations and starts api.`;

const PREFIX = "arti restore";

const EMPTY_QUERY = "select count(*) from pg_tables where schemaname not in ('pg_catalog','information_schema')";

function stoppedFailure(step: string, code: number): Outcome {
  return fail(
    EXIT.stepFailed,
    "step_failed",
    `${PREFIX}: the ${step} step failed (exit ${code}); the api service is stopped; fix the failure and run arti restore again.`,
  );
}

function stepMessage(message: string): Outcome {
  return fail(EXIT.stepFailed, "step_failed", `${PREFIX}: ${message}.`);
}

function stoppedMessage(message: string): Outcome {
  return fail(EXIT.stepFailed, "step_failed", `${PREFIX}: ${message}; the api service is stopped.`);
}

function fileExists(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

async function runRestore(context: CommandContext, words: string[]): Promise<Outcome> {
  const parsed = parseCommandArgs(words, {
    booleans: ["clean", "yes"],
    strings: ["storage"],
    minPositionals: 1,
    maxPositionals: 1,
  });
  if (!parsed.ok) return usageFailure(USAGE);
  if (context.target.kind !== "compose") {
    return fail(EXIT.config, "config", `${PREFIX}: this command needs a compose target.`);
  }
  const target: ComposeTarget = context.target;
  const { io, runner } = context;

  const dumpPath = resolve(io.cwd, parsed.args.positionals[0] ?? "");
  if (!fileExists(dumpPath)) {
    return fail(EXIT.config, "config", `${PREFIX}: the dump file ${dumpPath} does not exist.`);
  }
  const storageArg = parsed.args.value("storage");
  const storagePath = storageArg === undefined ? undefined : resolve(io.cwd, storageArg);
  if (storagePath !== undefined && !fileExists(storagePath)) {
    return fail(EXIT.config, "config", `${PREFIX}: the storage archive ${storagePath} does not exist.`);
  }

  const databaseUrl = target.env.DATABASE_URL?.trim();
  if (databaseUrl === undefined || databaseUrl === "") {
    return fail(EXIT.config, "config", `${PREFIX}: DATABASE_URL is not set in the env file.`);
  }
  const identity = databaseIdentity(databaseUrl);
  if (identity === null || describeDatabaseUrl(databaseUrl) === "unknown") {
    return fail(EXIT.config, "config", `${PREFIX}: DATABASE_URL must be a valid postgres:// URL.`);
  }
  const libpq = libpqEnv(databaseUrl, PREFIX);
  if ("failure" in libpq) return libpq.failure;
  const envNames = Object.keys(libpq.env);

  const found = await findApiContainer(target, runner);
  if (found.result.code === 127) return dockerUnavailable(PREFIX);
  if (found.result.code !== 0) return stepMessage(`the container discovery step failed (exit ${found.result.code})`);
  if (found.id === null) {
    return fail(
      EXIT.unavailable,
      "api_missing",
      `${PREFIX}: the api container does not exist; deploy the stack first.`,
    );
  }
  const id = found.id;

  const inspected = await apiInspect(PREFIX, target, runner, id);
  if (inspected.failure !== null) return inspected.failure;
  const network = inspectNetwork(inspected.inspect);
  if (network === null) return stepMessage("the api container has no network");

  const driver = resolveStorageDriver(target.env);
  if ("error" in driver) return fail(EXIT.config, "config", `${PREFIX}: ${driver.error}`);
  if (storagePath !== undefined && driver.driver === "s3") {
    return fail(
      EXIT.refused,
      "storage_s3",
      `${PREFIX}: --storage cannot restore the s3 driver; restore the bucket with your provider's tools.`,
    );
  }

  const image = await resolveClientImage(PREFIX, target, runner, id, inspected.inspect, {
    whenStopped: "the api container is stopped; start it so the database server version can be read.",
  });
  if ("failure" in image) return image.failure;

  const counted = await docker(
    runner,
    pgContainerArgs(network, id, image.image, envNames, ["psql", "-At", "-c", EMPTY_QUERY]),
    { stdio: "capture", cwd: target.projectDirectory, env: { ...processEnv(io), ...libpq.env } },
  );
  if (counted.code === 127) return dockerUnavailable(PREFIX);
  if (counted.code !== 0) return stepMessage(`the empty check step failed (exit ${counted.code})`);
  const count = Number(counted.stdout.trim().split("\n").pop() ?? "");
  if (!Number.isInteger(count) || count < 0) {
    return stepMessage("the database table count could not be read");
  }
  if (count > 0 && !parsed.args.has("clean")) {
    return fail(
      EXIT.refused,
      "not_empty",
      `${PREFIX}: the database ${identity.name} on ${identity.address} is not empty; restore into an empty database or pass --clean to replace its contents.`,
    );
  }

  const action = `the restore into ${identity.name} on ${identity.address}`;
  const answered = await confirm(io, {
    prefix: PREFIX,
    expected: identity.name,
    action,
    yes: parsed.args.has("yes"),
  });
  if (!answered) return notConfirmedOutcome(PREFIX, identity.name, action);

  const stopped = await docker(runner, [...composeBaseArgs(target), "stop", "api"], {
    stdio: "capture",
    cwd: target.projectDirectory,
  });
  if (stopped.code === 127) return dockerUnavailable(PREFIX);
  if (stopped.code !== 0) return stepFailure(PREFIX, "stop api", stopped.code);
  const lines = ["stopped api"];

  const restoreFlags = parsed.args.has("clean") ? ["--clean", "--if-exists"] : [];
  const restored = await docker(
    runner,
    pgContainerArgs(
      network,
      id,
      image.image,
      envNames,
      ["pg_restore", "--no-owner", "--no-privileges", ...restoreFlags, `--dbname=${identity.name}`, "/restore/db.dump"],
      ["-v", `${dumpPath}:/restore/db.dump:ro`],
    ),
    { stdio: "capture", cwd: target.projectDirectory, env: { ...processEnv(io), ...libpq.env } },
  );
  if (restored.code !== 0) return stoppedFailure("pg_restore", restored.code);
  lines.push(`restored ${dumpPath}`);

  if (storagePath !== undefined && driver.driver === "local") {
    const apiImage = inspectImage(inspected.inspect);
    if (apiImage === null) return stoppedMessage("the api container image is unknown");
    const extracted = await docker(
      runner,
      [
        "run",
        "--rm",
        "--user",
        "root",
        "--volumes-from",
        id,
        "-v",
        `${storagePath}:/restore/storage.tar.gz:ro`,
        "--entrypoint",
        "tar",
        apiImage,
        "xzf",
        "/restore/storage.tar.gz",
        "-C",
        driver.root,
      ],
      { stdio: "capture", cwd: target.projectDirectory },
    );
    if (extracted.code !== 0) return stoppedFailure("storage archive", extracted.code);
    lines.push(`restored ${storagePath}`);
  }

  const migrated = await docker(runner, [...composeBaseArgs(target), "run", "--rm", "migrate"], {
    stdio: "capture",
    cwd: target.projectDirectory,
  });
  if (migrated.code !== 0) return stoppedFailure("migrate", migrated.code);
  lines.push("applied migrations");

  const started = await docker(runner, [...composeBaseArgs(target), "start", "api"], {
    stdio: "capture",
    cwd: target.projectDirectory,
  });
  if (started.code !== 0) return stoppedFailure("start api", started.code);
  lines.push("started api");

  return ok(
    {
      dump: dumpPath,
      database: identity.name,
      address: identity.address,
      clean: parsed.args.has("clean"),
      storage: storagePath ?? null,
    },
    lines,
  );
}

export const restoreCommands: CommandDef[] = [
  {
    path: ["restore"],
    usage: USAGE,
    help: HELP,
    targets: ["compose"],
    forward: false,
    run: runRestore,
  },
];
