import { createHash } from "node:crypto";
import { chmodSync, createReadStream, mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";

import type { CommandContext } from "../core/command.ts";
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
} from "./docker.ts";
import { apiInspect, libpqEnv, pgContainerArgs, resolveClientImage } from "./postgres.ts";
import { resolveStorageDriver } from "./storage.ts";

export const S3_STORAGE_REASON = "back up the bucket with your provider's tools";

const PREFIX = "arti backup";

export type BackupOptions = {
  output?: string;
  storage: boolean;
  retainDays?: number;
  pgImage?: string;
};

export function timestamp(now: Date): string {
  return `${now.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
}

function isBackupName(name: string): boolean {
  return name.startsWith("artiflow-") && (name.endsWith(".dump") || name.endsWith("-storage.tar.gz"));
}

async function fileDigest(path: string): Promise<{ bytes: number; sha256: string }> {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    const buffer = chunk as Buffer;
    bytes += buffer.length;
    hash.update(buffer);
  }
  return { bytes, sha256: hash.digest("hex") };
}

function removePartial(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    return;
  }
}

export function pruneBackups(directory: string, days: number, now: Date): string[] {
  const cutoff = now.getTime() - days * 86_400_000;
  const removed: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(directory).sort();
  } catch {
    return removed;
  }
  for (const name of entries) {
    if (!isBackupName(name)) continue;
    const path = resolve(directory, name);
    let info;
    try {
      info = statSync(path);
    } catch {
      continue;
    }
    if (!info.isFile() || info.mtimeMs >= cutoff) continue;
    try {
      unlinkSync(path);
      removed.push(path);
    } catch {
      continue;
    }
  }
  return removed;
}

function backupDirectory(context: CommandContext, target: ComposeTarget, output: string | undefined): string {
  if (output !== undefined) return resolve(context.io.cwd, output);
  return target.backupDirectory ?? resolve(context.io.cwd, "backups");
}

export async function createBackup(
  context: CommandContext,
  target: ComposeTarget,
  options: BackupOptions,
): Promise<Outcome> {
  const { io, runner } = context;
  const directory = backupDirectory(context, target, options.output);
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
  } catch {
    return fail(EXIT.config, "config", `${PREFIX}: the backup directory ${directory} cannot be created.`);
  }

  const databaseUrl = target.env.DATABASE_URL?.trim();
  if (databaseUrl === undefined || databaseUrl === "") {
    return fail(EXIT.config, "config", `${PREFIX}: DATABASE_URL is not set in the env file.`);
  }

  const libpq = libpqEnv(databaseUrl, PREFIX);
  if ("failure" in libpq) return libpq.failure;
  const envNames = Object.keys(libpq.env);

  const driver = resolveStorageDriver(target.env);
  if ("error" in driver) return fail(EXIT.config, "config", `${PREFIX}: ${driver.error}`);

  const found = await findApiContainer(target, runner);
  if (found.result.code === 127) return dockerUnavailable(PREFIX);
  if (found.result.code !== 0) return stepFailure(PREFIX, "container discovery", found.result.code);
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
  if (network === null) {
    return fail(EXIT.stepFailed, "step_failed", `${PREFIX}: the api container has no network.`);
  }

  const image = await resolveClientImage(PREFIX, target, runner, id, inspected.inspect, {
    pgImage: options.pgImage,
    whenStopped: "the api container is stopped; pass --pg-image postgres:<major>-alpine to choose the client image.",
  });
  if ("failure" in image) return image.failure;

  const stamp = timestamp(io.now());
  const dumpPath = resolve(directory, `artiflow-${stamp}.dump`);
  const dump = await docker(
    runner,
    pgContainerArgs(network, id, image.image, envNames, ["pg_dump", "-Fc", "--no-owner"]),
    {
      stdio: "capture",
      cwd: target.projectDirectory,
      stdoutFile: dumpPath,
      env: { ...processEnv(io), ...libpq.env },
    },
  );
  if (dump.code === 127) {
    removePartial(dumpPath);
    return dockerUnavailable(PREFIX);
  }
  if (dump.code !== 0) {
    removePartial(dumpPath);
    return fail(
      EXIT.stepFailed,
      "step_failed",
      `${PREFIX}: the pg_dump step failed (exit ${dump.code}); the partial dump was removed.`,
    );
  }
  const databaseFile = { path: dumpPath, ...(await fileDigest(dumpPath)) };
  const lines = [`database ${databaseFile.path} ${databaseFile.bytes} bytes sha256 ${databaseFile.sha256}`];

  let storage: Record<string, unknown> | null = null;
  if (options.storage && driver.driver === "local") {
    const apiImage = inspectImage(inspected.inspect);
    if (apiImage === null) {
      return fail(EXIT.stepFailed, "step_failed", `${PREFIX}: the api container image is unknown.`);
    }
    const storagePath = resolve(directory, `artiflow-${stamp}-storage.tar.gz`);
    const archived = await docker(
      runner,
      [
        "run",
        "--rm",
        "--volumes-from",
        `${id}:ro`,
        "--entrypoint",
        "tar",
        apiImage,
        "czf",
        "-",
        "-C",
        driver.root,
        ".",
      ],
      { stdio: "capture", cwd: target.projectDirectory, stdoutFile: storagePath },
    );
    if (archived.code === 127) {
      removePartial(storagePath);
      return dockerUnavailable(PREFIX);
    }
    if (archived.code !== 0) {
      removePartial(storagePath);
      return fail(
        EXIT.stepFailed,
        "step_failed",
        `${PREFIX}: the storage archive step failed (exit ${archived.code}); the partial archive was removed.`,
      );
    }
    const storageFile = { driver: "local", path: storagePath, ...(await fileDigest(storagePath)) };
    storage = storageFile;
    lines.push(`storage ${storageFile.path} ${storageFile.bytes} bytes sha256 ${storageFile.sha256}`);
  } else if (options.storage) {
    storage = { driver: "s3", included: false, reason: S3_STORAGE_REASON };
    lines.push(`storage not included: ${S3_STORAGE_REASON}`);
  }

  const removed = options.retainDays === undefined ? [] : pruneBackups(directory, options.retainDays, io.now());
  for (const path of removed) lines.push(`removed ${path}`);

  return ok({ database: databaseFile, storage, removed }, lines);
}
