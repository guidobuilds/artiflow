import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { parseCommandArgs, usageFailure } from "../core/args.ts";
import { apiContainerId, composeBaseArgs } from "../core/compose.ts";
import type { CommandContext, CommandDef } from "../core/command.ts";
import { confirm, notConfirmedOutcome } from "../core/confirm.ts";
import { EXIT } from "../core/exit-codes.ts";
import { fail, ok, type Outcome } from "../core/outcome.ts";
import type { Runner } from "../core/runner.ts";
import type { ComposeTarget } from "../core/target.ts";
import { dockerUnavailable, stepFailure } from "../ops/docker.ts";
import { createBackup, timestamp } from "../ops/backup.ts";

const UP_USAGE = "deploy up [--version X] [--backup] [--no-pull] [--yes] [SERVICE...]";
const UP_HELP = `Deploy a release: resolve the version, confirm it, keep a copy of the env file, optionally back
up, check out the tag, pull, start the stack, wait for the api health check and prune old images.`;
const BUILD_USAGE = "deploy build [--yes]";
const BUILD_HELP = `Build the images from the checkout with docker-compose.build.yml and start the stack.`;
const LOGS_USAGE = "deploy logs [--follow] [SERVICE]";
const LOGS_HELP = `Stream the logs of the stack or one service. The logs go to stdout, so --json is refused.`;
const DOWN_USAGE = "deploy down [--yes]";
const DOWN_HELP = `Stop the stack without removing its volumes. The confirmation is the compose project name.`;
const STATUS_USAGE = "deploy status";
const STATUS_HELP = `Print the release in the env file and one line per container: service, state, health and image.`;

const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/;

const UP_PREFIX = "arti deploy up";
const BUILD_PREFIX = "arti deploy build";
const LOGS_PREFIX = "arti deploy logs";
const DOWN_PREFIX = "arti deploy down";
const STATUS_PREFIX = "arti deploy status";

export function validVersion(value: string): boolean {
  return VERSION_PATTERN.test(value);
}

export function writeVersionToEnvFile(envFile: string, version: string, now: Date): string {
  const text = readFileSync(envFile, "utf8");
  const mode = statSync(envFile).mode & 0o777;
  const base = `${envFile}.pre-${version}`;
  let copy = base;
  if (existsSync(copy)) copy = `${base}.${timestamp(now)}`;
  let counter = 2;
  while (existsSync(copy)) {
    copy = `${base}.${timestamp(now)}-${counter}`;
    counter += 1;
  }
  writeFileSync(copy, text, { mode: 0o600, flag: "wx" });
  chmodSync(copy, 0o600);

  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  let replaced = false;
  const next = lines.map((line) => {
    const match = /^(\s*(?:export\s+)?)ARTIFLOW_VERSION\s*=/.exec(line);
    if (match === null) return line;
    replaced = true;
    return `${match[1] ?? ""}ARTIFLOW_VERSION=${version}`;
  });
  if (!replaced) {
    if (next.length > 0 && next[next.length - 1] === "") next.splice(next.length - 1, 0, `ARTIFLOW_VERSION=${version}`);
    else next.push(`ARTIFLOW_VERSION=${version}`);
  }
  writeFileSync(envFile, next.join(eol));
  chmodSync(envFile, mode);
  return copy;
}

function declaredName(file: string): string | null {
  try {
    const text = readFileSync(file, "utf8");
    const match = /^name:\s*(.+?)\s*$/m.exec(text);
    if (match === null) return null;
    const value = (match[1] ?? "").replace(/^["']|["']$/g, "").trim();
    return value === "" ? null : value;
  } catch {
    return null;
  }
}

function environmentName(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? null : trimmed;
}

export function projectName(target: ComposeTarget, processEnv: Record<string, string | undefined>): string {
  const fromProcess = environmentName(processEnv.COMPOSE_PROJECT_NAME);
  if (fromProcess !== null) return fromProcess;

  const fromEnvFile = environmentName(target.env.COMPOSE_PROJECT_NAME);
  if (fromEnvFile !== null) return fromEnvFile;

  for (let index = target.composeFiles.length - 1; index >= 0; index -= 1) {
    const file = target.composeFiles[index];
    if (file === undefined) continue;
    const name = declaredName(file);
    if (name !== null) return name;
  }
  return basename(target.projectDirectory);
}

export type StatusRow = { service: string; state: string; health: string; image: string };

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function parseDockerPs(stdout: string): StatusRow[] {
  const trimmed = stdout.trim();
  if (trimmed === "") return [];
  const rows: Record<string, unknown>[] = [];
  if (trimmed.startsWith("[")) {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (typeof item === "object" && item !== null) rows.push(item as Record<string, unknown>);
      }
    }
  } else {
    for (const line of trimmed.split("\n")) {
      const text = line.trim();
      if (text === "") continue;
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === "object" && parsed !== null) rows.push(parsed as Record<string, unknown>);
    }
  }
  return rows.map((row) => ({
    service: textOf(row.Service),
    state: textOf(row.State),
    health: textOf(row.Health),
    image: textOf(row.Image),
  }));
}

export type HealthWaitOptions = { timeoutMs?: number; intervalMs?: number; sleep?: (ms: number) => Promise<void> };

export async function waitForApiHealthy(
  runner: Runner,
  target: ComposeTarget,
  prefix: string,
  options: HealthWaitOptions = {},
): Promise<Outcome> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const intervalMs = options.intervalMs ?? 2_000;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const id = await apiContainerId(target, runner);
    if (id !== null) {
      const result = await runner.run(
        "docker",
        ["inspect", "--format", "{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}", id],
        { stdio: "capture", cwd: target.projectDirectory },
      );
      if (result.code === 127) return dockerUnavailable(prefix);
      if (result.code === 0 && result.stdout.trim() === "healthy") return ok({ healthy: true }, []);
    }
    if (Date.now() >= deadline) {
      return fail(
        EXIT.stepFailed,
        "step_failed",
        `${prefix}: the health check step failed; the api container did not become healthy within ${Math.round(
          timeoutMs / 1000,
        )} seconds.`,
      );
    }
    await sleep(intervalMs);
  }
}

function versionFromEnv(target: ComposeTarget): string {
  return target.env.ARTIFLOW_VERSION?.trim() ?? "";
}

async function gitStep(runner: Runner, prefix: string, args: string[], step: string): Promise<Outcome | null> {
  const result = await runner.run("git", args, { stdio: "capture" });
  if (result.code === 127) {
    return fail(EXIT.unavailable, "git_unavailable", `${prefix}: git is not available on this host.`);
  }
  if (result.code !== 0) return stepFailure(prefix, step, result.code);
  return null;
}

async function deployUp(context: CommandContext, target: ComposeTarget, words: string[]): Promise<Outcome> {
  const parsed = parseCommandArgs(words, {
    booleans: ["backup", "no-pull", "yes"],
    strings: ["version"],
  });
  if (!parsed.ok) return usageFailure(UP_USAGE);
  const { io, runner } = context;

  const flagVersion = parsed.args.value("version");
  let version: string;
  if (flagVersion !== undefined) {
    if (!validVersion(flagVersion)) {
      return fail(EXIT.usage, "usage", `${UP_PREFIX}: the version must look like 1.2.3 or 1.2.3-rc.1.`);
    }
    version = flagVersion;
  } else {
    const envVersion = versionFromEnv(target);
    if (envVersion === "") {
      return fail(
        EXIT.config,
        "config",
        `${UP_PREFIX}: no release version is set; pass --version or set ARTIFLOW_VERSION in the env file.`,
      );
    }
    if (!validVersion(envVersion)) {
      return fail(EXIT.config, "config", `${UP_PREFIX}: ARTIFLOW_VERSION must look like 1.2.3 or 1.2.3-rc.1.`);
    }
    version = envVersion;
  }

  if (target.checkout) {
    const status = await runner.run("git", ["-C", target.projectDirectory, "status", "--porcelain"], {
      stdio: "capture",
    });
    if (status.code === 127) {
      return fail(EXIT.unavailable, "git_unavailable", `${UP_PREFIX}: git is not available on this host.`);
    }
    if (status.code !== 0) return stepFailure(UP_PREFIX, "checkout status", status.code);
    if (status.stdout.trim() !== "") {
      return fail(
        EXIT.refused,
        "checkout_dirty",
        `${UP_PREFIX}: the checkout ${target.projectDirectory} has local changes; commit or discard them before deploying a release.`,
      );
    }
  }

  const answered = await confirm(io, {
    prefix: UP_PREFIX,
    expected: version,
    action: `the deploy of ${version}`,
    yes: parsed.args.has("yes"),
  });
  if (!answered) return notConfirmedOutcome(UP_PREFIX, version, `the deploy of ${version}`);

  if (flagVersion !== undefined) {
    try {
      writeVersionToEnvFile(target.envFile, version, io.now());
    } catch {
      return fail(EXIT.stepFailed, "step_failed", `${UP_PREFIX}: the env file ${target.envFile} could not be updated.`);
    }
  }

  const lines: string[] = [];
  if (parsed.args.has("backup")) {
    const backup = await createBackup(context, target, { storage: false });
    if (backup.kind === "failed") return backup;
    lines.push(...backup.lines);
  }

  if (target.checkout) {
    const fetched = await gitStep(runner, UP_PREFIX, ["-C", target.projectDirectory, "fetch", "--tags"], "fetch");
    if (fetched !== null) return fetched;
    const checkedOut = await gitStep(
      runner,
      UP_PREFIX,
      ["-C", target.projectDirectory, "checkout", "--detach", `v${version}`],
      "checkout",
    );
    if (checkedOut !== null) return checkedOut;
  }

  const pulled = parsed.args.has("no-pull");
  if (!pulled) {
    const result = await runner.run("docker", [...composeBaseArgs(target), "pull"], {
      stdio: "inherit",
      cwd: target.projectDirectory,
    });
    if (result.code === 127) return dockerUnavailable(UP_PREFIX);
    if (result.code !== 0) return stepFailure(UP_PREFIX, "pull", result.code);
  }

  const services = parsed.args.positionals;
  const started = await runner.run("docker", [...composeBaseArgs(target), "up", "-d", ...services], {
    stdio: "inherit",
    cwd: target.projectDirectory,
  });
  if (started.code === 127) return dockerUnavailable(UP_PREFIX);
  if (started.code !== 0) return stepFailure(UP_PREFIX, "up", started.code);

  const healthy = await waitForApiHealthy(runner, target, UP_PREFIX);
  if (healthy.kind === "failed") return healthy;

  const pruned = await runner.run("docker", ["image", "prune", "-f"], {
    stdio: "capture",
    cwd: target.projectDirectory,
  });
  if (pruned.code === 127) return dockerUnavailable(UP_PREFIX);
  if (pruned.code !== 0) return stepFailure(UP_PREFIX, "prune", pruned.code);

  lines.push(
    `release ${version}`,
    pulled ? "skipped the pull" : "pulled images",
    "started the stack",
    "api is healthy",
    "pruned unused images",
  );
  return ok(
    { version, checkout: target.checkout, pulled: !pulled, services, backup: parsed.args.has("backup") },
    lines,
  );
}

async function deployBuild(context: CommandContext, target: ComposeTarget, words: string[]): Promise<Outcome> {
  const parsed = parseCommandArgs(words, { booleans: ["yes"], maxPositionals: 0 });
  if (!parsed.ok) return usageFailure(BUILD_USAGE);
  const version = versionFromEnv(target);
  if (version === "") {
    return fail(EXIT.config, "config", `${BUILD_PREFIX}: ARTIFLOW_VERSION is not set in the env file.`);
  }
  if (!validVersion(version)) {
    return fail(EXIT.config, "config", `${BUILD_PREFIX}: ARTIFLOW_VERSION must look like 1.2.3 or 1.2.3-rc.1.`);
  }
  const answered = await confirm(context.io, {
    prefix: BUILD_PREFIX,
    expected: version,
    action: `the build of ${version}`,
    yes: parsed.args.has("yes"),
  });
  if (!answered) return notConfirmedOutcome(BUILD_PREFIX, version, `the build of ${version}`);

  const buildFile = join(target.projectDirectory, "docker-compose.build.yml");
  const result = await context.runner.run(
    "docker",
    [...composeBaseArgs(target), "-f", buildFile, "up", "-d", "--build"],
    { stdio: "inherit", cwd: target.projectDirectory },
  );
  if (result.code === 127) return dockerUnavailable(BUILD_PREFIX);
  if (result.code !== 0) return stepFailure(BUILD_PREFIX, "build", result.code);
  return ok({ version, built: true }, [`release ${version}`, "built and started the stack"]);
}

async function deployLogs(context: CommandContext, target: ComposeTarget, words: string[]): Promise<Outcome> {
  const parsed = parseCommandArgs(words, { booleans: ["follow"], maxPositionals: 1 });
  if (!parsed.ok) return usageFailure(LOGS_USAGE);
  if (context.json) {
    return fail(EXIT.usage, "usage", `${LOGS_PREFIX}: --json is not supported because the logs stream to stdout.`);
  }
  const service = parsed.args.positionals[0];
  const args = [...composeBaseArgs(target), "logs"];
  if (parsed.args.has("follow")) args.push("--follow");
  if (service !== undefined) args.push(service);
  const result = await context.runner.run("docker", args, { stdio: "inherit", cwd: target.projectDirectory });
  if (result.code === 127) return dockerUnavailable(LOGS_PREFIX);
  if (result.code !== 0) return stepFailure(LOGS_PREFIX, "logs", result.code);
  return ok({ follow: parsed.args.has("follow"), service: service ?? null }, []);
}

async function deployDown(context: CommandContext, target: ComposeTarget, words: string[]): Promise<Outcome> {
  const parsed = parseCommandArgs(words, { booleans: ["yes"], maxPositionals: 0 });
  if (!parsed.ok) return usageFailure(DOWN_USAGE);
  const name = projectName(target, context.io.env);
  const answered = await confirm(context.io, {
    prefix: DOWN_PREFIX,
    expected: name,
    action: "stopping the stack",
    yes: parsed.args.has("yes"),
  });
  if (!answered) return notConfirmedOutcome(DOWN_PREFIX, name, "stopping the stack");
  const result = await context.runner.run("docker", [...composeBaseArgs(target), "down"], {
    stdio: "inherit",
    cwd: target.projectDirectory,
  });
  if (result.code === 127) return dockerUnavailable(DOWN_PREFIX);
  if (result.code !== 0) return stepFailure(DOWN_PREFIX, "down", result.code);
  return ok({ project: name, stopped: true }, [`stopped ${name}`]);
}

async function deployStatus(context: CommandContext, target: ComposeTarget, words: string[]): Promise<Outcome> {
  const parsed = parseCommandArgs(words, { maxPositionals: 0 });
  if (!parsed.ok) return usageFailure(STATUS_USAGE);
  const result = await context.runner.run("docker", [...composeBaseArgs(target), "ps", "-a", "--format", "json"], {
    stdio: "capture",
    cwd: target.projectDirectory,
  });
  if (result.code === 127) return dockerUnavailable(STATUS_PREFIX);
  if (result.code !== 0) return stepFailure(STATUS_PREFIX, "status", result.code);
  let services: StatusRow[];
  try {
    services = parseDockerPs(result.stdout);
  } catch {
    return fail(EXIT.stepFailed, "step_failed", `${STATUS_PREFIX}: the container status could not be read.`);
  }
  const release = versionFromEnv(target) || "unset";
  if (services.length === 0) return ok({ release, services }, ["no containers"]);
  const lines = services.map((row) => `${row.service} ${row.state} ${row.health} ${row.image}`.split(/\s+/).join(" "));
  return ok({ release, services }, lines);
}

function composeTarget(context: CommandContext, prefix: string): ComposeTarget | Outcome {
  if (context.target.kind === "compose") return context.target;
  return fail(EXIT.config, "config", `${prefix}: this command needs a compose target.`);
}

function isFailure(value: ComposeTarget | Outcome): value is Outcome {
  return "kind" in value && value.kind === "failed";
}

async function runUp(context: CommandContext, words: string[]): Promise<Outcome> {
  const target = composeTarget(context, UP_PREFIX);
  if (isFailure(target)) return target;
  return deployUp(context, target, words);
}

async function runBuild(context: CommandContext, words: string[]): Promise<Outcome> {
  const target = composeTarget(context, BUILD_PREFIX);
  if (isFailure(target)) return target;
  return deployBuild(context, target, words);
}

async function runLogs(context: CommandContext, words: string[]): Promise<Outcome> {
  const target = composeTarget(context, LOGS_PREFIX);
  if (isFailure(target)) return target;
  return deployLogs(context, target, words);
}

async function runDown(context: CommandContext, words: string[]): Promise<Outcome> {
  const target = composeTarget(context, DOWN_PREFIX);
  if (isFailure(target)) return target;
  return deployDown(context, target, words);
}

async function runStatus(context: CommandContext, words: string[]): Promise<Outcome> {
  const target = composeTarget(context, STATUS_PREFIX);
  if (isFailure(target)) return target;
  return deployStatus(context, target, words);
}

export const deployCommands: CommandDef[] = [
  {
    path: ["deploy", "up"],
    usage: UP_USAGE,
    help: UP_HELP,
    targets: ["compose"],
    forward: false,
    run: runUp,
  },
  {
    path: ["deploy", "build"],
    usage: BUILD_USAGE,
    help: BUILD_HELP,
    targets: ["compose"],
    forward: false,
    run: runBuild,
  },
  {
    path: ["deploy", "logs"],
    usage: LOGS_USAGE,
    help: LOGS_HELP,
    targets: ["compose"],
    forward: false,
    run: runLogs,
  },
  {
    path: ["deploy", "down"],
    usage: DOWN_USAGE,
    help: DOWN_HELP,
    targets: ["compose"],
    forward: false,
    run: runDown,
  },
  {
    path: ["deploy", "status"],
    usage: STATUS_USAGE,
    help: STATUS_HELP,
    targets: ["compose"],
    forward: false,
    run: runStatus,
  },
];
