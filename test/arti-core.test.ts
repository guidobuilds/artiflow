import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { COMMANDS } from "../apps/api/src/cli/commands/index.ts";
import { parseCommandArgs, parseGlobalArgs, type GlobalOptions } from "../apps/api/src/cli/core/args.ts";
import type { CommandDef } from "../apps/api/src/cli/core/command.ts";
import { composeBaseArgs, forwardToApi } from "../apps/api/src/cli/core/compose.ts";
import { confirm, notConfirmedOutcome } from "../apps/api/src/cli/core/confirm.ts";
import { describeDatabaseUrl, parseEnvFile } from "../apps/api/src/cli/core/env-file.ts";
import { EXIT } from "../apps/api/src/cli/core/exit-codes.ts";
import type { Io } from "../apps/api/src/cli/core/io.ts";
import { fail, ok } from "../apps/api/src/cli/core/outcome.ts";
import { realRunner, type RunOptions, type Runner } from "../apps/api/src/cli/core/runner.ts";
import { resolveTarget, type ComposeTarget } from "../apps/api/src/cli/core/target.ts";
import { runArti } from "../apps/api/src/cli/run.ts";
import { recordAdminEvent, withAuditOnStderr } from "../apps/api/src/logging/admin-events.ts";

type FakeIo = Io & { out: string[]; err: string[]; answers: string[] };

function fakeIo(overrides: Partial<Io> = {}): FakeIo {
  const out: string[] = [];
  const err: string[] = [];
  const answers: string[] = [];
  return {
    out,
    err,
    answers,
    stdout(line: string): void {
      out.push(line);
    },
    stderr(line: string): void {
      err.push(line);
    },
    async readLine(): Promise<string | null> {
      return answers.length === 0 ? null : (answers.shift() ?? null);
    },
    env: {},
    cwd: process.cwd(),
    now: () => new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

type RunnerCall = { command: string; args: string[]; options: RunOptions | undefined };

type FakeRunner = Runner & { calls: RunnerCall[] };

function fakeRunner(script: (call: RunnerCall) => { code: number; stdout?: string; stderr?: string }): FakeRunner {
  const calls: RunnerCall[] = [];
  return {
    calls,
    async run(command: string, args: string[], options?: RunOptions) {
      const call: RunnerCall = { command, args, options };
      calls.push(call);
      const result = script(call);
      return { code: result.code, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
    },
  };
}

const temporaryDirectories: string[] = [];

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "arti-core-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop();
    if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
  }
});

async function withCommand<T>(definition: CommandDef, fn: () => Promise<T>): Promise<T> {
  COMMANDS.push(definition);
  try {
    return await fn();
  } finally {
    COMMANDS.pop();
  }
}

const SECRET = "2f8a1c9e4b7d6a3f0e5c8b2d9a1f4c7e";

test("global options are read anywhere before the separator", () => {
  const parsed = parseGlobalArgs([
    "version",
    "--json",
    "--target",
    "compose",
    "--env-file",
    ".env.prod",
    "--compose-file",
    "a.yml",
    "--compose-file",
    "b.yml",
    "--project-directory",
    "/srv/artiflow",
  ]);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.words, ["version"]);
  assert.equal(parsed.options.json, true);
  assert.equal(parsed.options.target, "compose");
  assert.equal(parsed.options.envFile, ".env.prod");
  assert.deepEqual(parsed.options.composeFiles, ["a.yml", "b.yml"]);
  assert.equal(parsed.options.projectDirectory, "/srv/artiflow");
});

test("everything after the separator stays a word", () => {
  const parsed = parseGlobalArgs(["--json", "version", "--", "--target", "compose"]);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.options.json, true);
  assert.equal(parsed.options.target, undefined);
  assert.deepEqual(parsed.words, ["version", "--target", "compose"]);
});

test("a global option without a value is reported as a usage error", () => {
  const parsed = parseGlobalArgs(["version", "--env-file"]);
  assert.equal(parsed.ok, false);
  if (parsed.ok) return;
  assert.match(parsed.message, /--env-file requires a value/);
});

test("the command parser reports unknown options and wrong positional counts", () => {
  const unknown = parseCommandArgs(["--nope"], {});
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.match(unknown.reason, /unknown option --nope/);

  const missing = parseCommandArgs([], { minPositionals: 1 });
  assert.equal(missing.ok, false);

  const extra = parseCommandArgs(["one", "two"], { maxPositionals: 1 });
  assert.equal(extra.ok, false);

  const flags = parseCommandArgs(["--yes", "--reassign-to", "person@example.com", "first"], {
    booleans: ["yes"],
    strings: ["reassign-to"],
    maxPositionals: 1,
  });
  assert.equal(flags.ok, true);
  if (!flags.ok) return;
  assert.equal(flags.args.has("yes"), true);
  assert.equal(flags.args.value("reassign-to"), "person@example.com");
  assert.deepEqual(flags.args.positionals, ["first"]);
});

test("version runs against a direct target and reads the environment", async () => {
  const io = fakeIo({ cwd: temporaryDirectory(), env: { ARTIFLOW_BUILD_VERSION: "1.2.3" } });
  const runner = fakeRunner(() => ({ code: 0 }));
  const code = await runArti(["version"], { io, runner });
  assert.equal(code, EXIT.ok);
  assert.deepEqual(io.out, ["arti 1.2.3"]);
  assert.deepEqual(io.err, []);
  assert.equal(runner.calls.length, 0);
});

test("json mode writes exactly one envelope line for success", async () => {
  const io = fakeIo({ cwd: temporaryDirectory(), env: { ARTIFLOW_BUILD_VERSION: "1.2.3" } });
  const code = await runArti(["version", "--json"], { io, runner: fakeRunner(() => ({ code: 0 })) });
  assert.equal(code, EXIT.ok);
  assert.equal(io.out.length, 1);
  assert.deepEqual(JSON.parse(io.out[0] ?? ""), {
    ok: true,
    command: "version",
    result: { cli: "1.2.3" },
  });
  assert.deepEqual(io.err, []);
});

test("the separator ends global option parsing", async () => {
  const io = fakeIo({ cwd: temporaryDirectory(), env: { ARTIFLOW_BUILD_VERSION: "1.2.3" } });
  const code = await runArti(["version", "--", "--json"], { io, runner: fakeRunner(() => ({ code: 0 })) });
  assert.equal(code, EXIT.usage);
  assert.deepEqual(io.out, []);
  assert.deepEqual(io.err, ["usage: arti version"]);
});

test("exit code 1 comes from a refused command", async () => {
  const io = fakeIo({ cwd: temporaryDirectory() });
  const definition: CommandDef = {
    path: ["test-refuse"],
    usage: "test-refuse",
    help: "test only",
    targets: ["direct"],
    forward: false,
    run: async () => fail(EXIT.refused, "refused", "arti test-refuse: refused."),
  };
  const code = await withCommand(definition, () =>
    runArti(["test-refuse"], { io, runner: fakeRunner(() => ({ code: 0 })) }),
  );
  assert.equal(code, EXIT.refused);
  assert.deepEqual(io.err, ["arti test-refuse: refused."]);
  assert.deepEqual(io.out, []);
});

test("exit code 2 comes from an unknown command", async () => {
  const io = fakeIo({ cwd: temporaryDirectory() });
  const code = await runArti(["missing"], { io, runner: fakeRunner(() => ({ code: 0 })) });
  assert.equal(code, EXIT.usage);
  assert.deepEqual(io.err, ['arti: unknown command "missing"; run arti --help.']);
});

test("exit code 3 comes from an invalid configuration", async () => {
  const io = fakeIo({ cwd: temporaryDirectory(), env: { DATABASE_URL: "postgres://db.example.com/artiflow" } });
  const code = await runArti(["config", "validate"], { io, runner: fakeRunner(() => ({ code: 0 })) });
  assert.equal(code, EXIT.config);
  assert.equal(io.out.length, 0);
  assert.match(io.err[0] ?? "", /^arti config validate: configuration is invalid: /);
});

test("exit code 3 comes from a target the command does not support", async () => {
  const io = fakeIo({ cwd: temporaryDirectory() });
  const definition: CommandDef = {
    path: ["test-compose"],
    usage: "test-compose",
    help: "test only",
    targets: ["compose"],
    forward: false,
    run: async () => ok({}, []),
  };
  const code = await withCommand(definition, () =>
    runArti(["test-compose"], { io, runner: fakeRunner(() => ({ code: 0 })) }),
  );
  assert.equal(code, EXIT.config);
  assert.match(io.err[0] ?? "", /this command needs a compose target; run it with --target compose\./);
});

test("exit code 4 comes from an unreachable docker host", async () => {
  const directory = temporaryDirectory();
  const envFile = join(directory, ".env.prod");
  const composeFile = join(directory, "compose.yml");
  writeFileSync(envFile, "ARTIFLOW_VERSION=0.9.0\n");
  writeFileSync(composeFile, "services: {}\n");
  const io = fakeIo({ cwd: directory });
  const runner = fakeRunner(() => ({ code: 127 }));
  const code = await runArti(["doctor", "--target", "compose", "--env-file", envFile, "--compose-file", composeFile], {
    io,
    runner,
  });
  assert.equal(code, EXIT.unavailable);
  assert.match(io.err[0] ?? "", /^arti doctor: docker: /);
});

test("a failing doctor json envelope carries its checks", async () => {
  const directory = temporaryDirectory();
  const envFile = join(directory, ".env.prod");
  const composeFile = join(directory, "compose.yml");
  writeFileSync(envFile, "ARTIFLOW_VERSION=0.9.0\n");
  writeFileSync(composeFile, "services: {}\n");
  const io = fakeIo({ cwd: directory });
  const code = await runArti(
    ["doctor", "--target", "compose", "--env-file", envFile, "--compose-file", composeFile, "--json"],
    { io, runner: fakeRunner(() => ({ code: 127 })) },
  );
  assert.equal(code, EXIT.unavailable);
  assert.equal(io.out.length, 1);
  const envelope = JSON.parse(io.out[0] ?? "") as {
    error?: { details?: { checks?: { name: string; status: string }[] } };
  };
  const checks = envelope.error?.details?.checks ?? [];
  assert.equal(
    checks.some((check) => check.name === "docker" && check.status === "fail"),
    true,
  );
  assert.deepEqual(io.err, []);
});

test("the compose doctor merges checks from a failing container doctor", async () => {
  const directory = temporaryDirectory();
  const envFile = join(directory, ".env.prod");
  const composeFile = join(directory, "compose.yml");
  writeFileSync(envFile, "ARTIFLOW_VERSION=0.9.0\n");
  writeFileSync(composeFile, "services: {}\n");
  const inner = JSON.stringify({
    ok: false,
    command: "doctor",
    exitCode: 4,
    error: {
      code: "doctor_failed",
      message: "arti doctor: database: unreachable",
      details: { checks: [{ name: "database", status: "fail", detail: "unreachable" }] },
    },
  });
  const runner = fakeRunner((call) => {
    if (call.args.includes("exec")) return { code: 4, stdout: inner };
    if (call.args.includes("ps")) return { code: 0, stdout: "container-id\n" };
    if (call.args[0] === "inspect") {
      return { code: 0, stdout: JSON.stringify([{ State: { Status: "running", Health: { Status: "healthy" } } }]) };
    }
    return { code: 0 };
  });
  const io = fakeIo({ cwd: directory });
  const code = await runArti(
    ["doctor", "--target", "compose", "--env-file", envFile, "--compose-file", composeFile, "--json"],
    { io, runner },
  );
  assert.equal(code, EXIT.unavailable);
  const envelope = JSON.parse(io.out[0] ?? "") as {
    error?: { details?: { checks?: { name: string; status: string }[] } };
  };
  const checks = envelope.error?.details?.checks ?? [];
  assert.equal(
    checks.some((check) => check.name === "database" && check.status === "fail"),
    true,
  );
});

test("the compose doctor merges checks from a healthy container doctor", async () => {
  const directory = temporaryDirectory();
  const envFile = join(directory, ".env.prod");
  const composeFile = join(directory, "compose.yml");
  writeFileSync(envFile, "ARTIFLOW_VERSION=0.9.0\n");
  writeFileSync(composeFile, "services: {}\n");
  const inner = JSON.stringify({
    ok: true,
    command: "doctor",
    result: { checks: [{ name: "database", status: "ok", detail: "db.example.com:5432/artiflow" }] },
  });
  const runner = fakeRunner((call) => {
    if (call.args.includes("exec")) return { code: 0, stdout: inner };
    if (call.args.includes("ps")) return { code: 0, stdout: "container-id\n" };
    if (call.args[0] === "inspect") {
      return { code: 0, stdout: JSON.stringify([{ State: { Status: "running", Health: { Status: "healthy" } } }]) };
    }
    return { code: 0 };
  });
  const io = fakeIo({ cwd: directory });
  const code = await runArti(
    ["doctor", "--target", "compose", "--env-file", envFile, "--compose-file", composeFile, "--json"],
    { io, runner },
  );
  assert.equal(code, EXIT.ok);
  const envelope = JSON.parse(io.out[0] ?? "") as {
    result?: { checks?: { name: string; status: string }[] };
  };
  const checks = envelope.result?.checks ?? [];
  assert.equal(
    checks.some((check) => check.name === "database" && check.status === "ok"),
    true,
  );
});

test("exit code 5 comes from a declined confirmation", async () => {
  const io = fakeIo({ cwd: temporaryDirectory() });
  const definition: CommandDef = {
    path: ["test-confirm"],
    usage: "test-confirm",
    help: "test only",
    targets: ["direct"],
    forward: false,
    run: async (context) => {
      const answered = await confirm(context.io, {
        prefix: "arti test-confirm",
        expected: "yes",
        action: "the test",
        yes: false,
      });
      return answered ? ok({}, []) : notConfirmedOutcome("arti test-confirm", "yes", "the test");
    },
  };
  const code = await withCommand(definition, () =>
    runArti(["test-confirm"], { io, runner: fakeRunner(() => ({ code: 0 })) }),
  );
  assert.equal(code, EXIT.notConfirmed);
  assert.match(io.err.join("\n"), /was not confirmed; type yes to confirm or pass --yes/);
});

test("exit code 6 comes from a failed external step", async () => {
  const io = fakeIo({ cwd: temporaryDirectory() });
  const definition: CommandDef = {
    path: ["test-step"],
    usage: "test-step",
    help: "test only",
    targets: ["direct"],
    forward: false,
    run: async () => fail(EXIT.stepFailed, "step_failed", "arti test-step: the step failed."),
  };
  const code = await withCommand(definition, () =>
    runArti(["test-step"], { io, runner: fakeRunner(() => ({ code: 0 })) }),
  );
  assert.equal(code, EXIT.stepFailed);
});

test("a json failure writes one parseable envelope on stdout", async () => {
  const io = fakeIo({ cwd: temporaryDirectory(), env: {} });
  const code = await runArti(["config", "validate", "--json"], {
    io,
    runner: fakeRunner(() => ({ code: 0 })),
  });
  assert.equal(code, EXIT.config);
  assert.equal(io.out.length, 1);
  const envelope = JSON.parse(io.out[0] ?? "") as {
    ok: boolean;
    command: string;
    exitCode: number;
    error: { code: string; message: string };
  };
  assert.equal(envelope.ok, false);
  assert.equal(envelope.command, "config validate");
  assert.equal(envelope.exitCode, EXIT.config);
  assert.equal(envelope.error.code, "config_invalid");
  assert.deepEqual(io.err, []);
});

test("help prints the command list and one command usage", async () => {
  const list = fakeIo({ cwd: temporaryDirectory() });
  assert.equal(await runArti(["--help"], { io: list, runner: fakeRunner(() => ({ code: 0 })) }), EXIT.ok);
  assert.match(list.out.join("\n"), /arti version/);

  const command = fakeIo({ cwd: temporaryDirectory() });
  assert.equal(
    await runArti(["help", "config", "validate"], { io: command, runner: fakeRunner(() => ({ code: 0 })) }),
    EXIT.ok,
  );
  assert.equal(command.out[0], "usage: arti config validate");
  assert.match(command.out[1] ?? "", /Load the API configuration/);

  const flag = fakeIo({ cwd: temporaryDirectory() });
  assert.equal(
    await runArti(["config", "validate", "--help"], { io: flag, runner: fakeRunner(() => ({ code: 0 })) }),
    EXIT.ok,
  );
  assert.equal(flag.out[0], "usage: arti config validate");
});

test("no arguments prints the command list to stderr and exits 2", async () => {
  const io = fakeIo({ cwd: temporaryDirectory() });
  const code = await runArti([], { io, runner: fakeRunner(() => ({ code: 0 })) });
  assert.equal(code, EXIT.usage);
  assert.deepEqual(io.out, []);
  assert.match(io.err.join("\n"), /arti doctor/);
});

test("confirmation skips the read with yes and writes nothing", async () => {
  const io = fakeIo();
  const answered = await confirm(io, { prefix: "arti test", expected: "yes", action: "the test", yes: true });
  assert.equal(answered, true);
  assert.deepEqual(io.out, []);
  assert.deepEqual(io.err, []);
  assert.deepEqual(io.answers, []);
});

test("confirmation writes the prompt to stderr and accepts the exact answer", async () => {
  const io = fakeIo();
  io.answers.push("yes");
  const answered = await confirm(io, { prefix: "arti test", expected: "yes", action: "the test", yes: false });
  assert.equal(answered, true);
  assert.deepEqual(io.out, []);
  assert.deepEqual(io.err, ["arti test: type yes to confirm the test:"]);
});

test("confirmation refuses empty, different and missing answers", async () => {
  const empty = fakeIo();
  empty.answers.push("");
  assert.equal(await confirm(empty, { prefix: "p", expected: "yes", action: "a", yes: false }), false);

  const different = fakeIo();
  different.answers.push("no");
  assert.equal(await confirm(different, { prefix: "p", expected: "yes", action: "a", yes: false }), false);

  const missing = fakeIo();
  assert.equal(await confirm(missing, { prefix: "p", expected: "yes", action: "a", yes: false }), false);
});

test("confirmation normalizes the answer when asked", async () => {
  const io = fakeIo();
  io.answers.push(" PERSON@Example.com ");
  const answered = await confirm(io, {
    prefix: "arti user purge",
    expected: "person@example.com",
    action: "the purge",
    yes: false,
    normalize: (value) => value.toLowerCase(),
  });
  assert.equal(answered, true);
});

test("the audit writer routes to stderr only inside the wrapper", async () => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const originalOut = process.stdout.write.bind(process.stdout);
  const originalErr = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array): boolean => {
    stdout.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array): boolean => {
    stderr.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    const event = {
      event: "role.granted",
      actorId: "console",
      actorRole: "console",
      subjectId: "subject-1",
      outcome: "applied",
    } as const;
    await withAuditOnStderr(async () => {
      recordAdminEvent(event);
    });
    recordAdminEvent(event);
  } finally {
    process.stdout.write = originalOut;
    process.stderr.write = originalErr;
  }
  assert.equal(stderr.length, 1);
  assert.equal(stdout.length, 1);
  assert.match(stdout[0] ?? "", /"event":"role.granted"/);
});

test("env files ignore comments and blank lines and strip quotes", () => {
  const parsed = parseEnvFile(
    ["# comment", "", 'export DATABASE_URL="postgres://db/name"', "SINGLE='value'", "PLAIN=plain", "NO_EQUALS"].join(
      "\n",
    ),
  );
  assert.equal(parsed.DATABASE_URL, "postgres://db/name");
  assert.equal(parsed.SINGLE, "value");
  assert.equal(parsed.PLAIN, "plain");
  assert.equal(parsed.NO_EQUALS, undefined);
});

test("describeDatabaseUrl never returns the user or the password", () => {
  const described = describeDatabaseUrl("postgres://person:hunter2@db.example.com:5432/artiflow?sslmode=require");
  assert.equal(described, "db.example.com:5432/artiflow");
  assert.equal(described.includes("person"), false);
  assert.equal(described.includes("hunter2"), false);
  assert.equal(describeDatabaseUrl("postgres://db.example.com/artiflow"), "db.example.com:5432/artiflow");
  assert.equal(describeDatabaseUrl("not a url"), "unknown");
});

test("target discovery follows the precedence rules", () => {
  const directory = temporaryDirectory();
  const stack = join(directory, "arti.json");
  writeFileSync(
    stack,
    JSON.stringify({
      envFile: "config/.env.prod",
      composeFiles: ["compose/base.yml", "compose/extra.yml"],
      projectDirectory: "checkout",
      checkout: true,
      backupDirectory: "backups",
    }),
  );
  mkdirSync(join(directory, "config"));
  writeFileSync(join(directory, "config", ".env.prod"), "ARTIFLOW_VERSION=1.0.0\n");

  const fromStack = resolveTarget({ options: parseOptions(), env: {}, cwd: directory });
  assert.equal(fromStack.kind, "compose");
  if (fromStack.kind !== "compose") return;
  assert.equal(fromStack.envFile, join(directory, "config", ".env.prod"));
  assert.deepEqual(fromStack.composeFiles, [
    join(directory, "compose", "base.yml"),
    join(directory, "compose", "extra.yml"),
  ]);
  assert.equal(fromStack.projectDirectory, join(directory, "checkout"));
  assert.equal(fromStack.checkout, true);
  assert.equal(fromStack.backupDirectory, join(directory, "backups"));
});

test("docker-compose.prod.yml and .env.prod in the working directory select compose", () => {
  const directory = temporaryDirectory();
  writeFileSync(join(directory, "docker-compose.prod.yml"), "services: {}\n");
  writeFileSync(join(directory, ".env.prod"), "ARTIFLOW_VERSION=1.0.0\n");
  const target = resolveTarget({ options: parseOptions(), env: {}, cwd: directory });
  assert.equal(target.kind, "compose");
  if (target.kind !== "compose") return;
  assert.deepEqual(target.composeFiles, [join(directory, "docker-compose.prod.yml")]);
  assert.equal(target.envFile, join(directory, ".env.prod"));
});

test("docker-compose.prod.yml alone keeps the direct target", () => {
  const directory = temporaryDirectory();
  writeFileSync(join(directory, "docker-compose.prod.yml"), "services: {}\n");
  const target = resolveTarget({ options: parseOptions(), env: {}, cwd: directory });
  assert.equal(target.kind, "direct");
});

test("the env file precedence puts the flag before ARTI_ENV_FILE and keeps the stack variable for compose", () => {
  const directory = temporaryDirectory();
  writeFileSync(join(directory, "flag.env"), "FLAG=1\n");
  writeFileSync(join(directory, "arti.env"), "ARTI=1\n");
  writeFileSync(join(directory, "prod.env"), "PROD=1\n");
  const options = parseOptions({ envFile: join(directory, "flag.env") });
  const target = resolveTarget({
    options,
    env: { ARTI_ENV_FILE: "arti.env", ARTIFLOW_PROD_ENV_FILE: "prod.env" },
    cwd: directory,
  });
  assert.equal(target.kind, "direct");
  if (target.kind !== "direct") return;
  assert.equal(target.envFile, join(directory, "flag.env"));
  assert.equal(target.env.FLAG, "1");

  const fromArti = resolveTarget({
    options: parseOptions(),
    env: { ARTI_ENV_FILE: "arti.env", ARTIFLOW_PROD_ENV_FILE: "prod.env" },
    cwd: directory,
  });
  assert.equal(fromArti.kind, "direct");
  if (fromArti.kind !== "direct") return;
  assert.equal(fromArti.envFile, join(directory, "arti.env"));

  const fromProd = resolveTarget({
    options: parseOptions(),
    env: { ARTIFLOW_PROD_ENV_FILE: "prod.env", PROCESS_ONLY: "kept" },
    cwd: directory,
  });
  assert.equal(fromProd.kind, "direct");
  if (fromProd.kind !== "direct") return;
  assert.equal(fromProd.envFile, undefined);
  assert.equal(fromProd.env.PROCESS_ONLY, "kept");
  assert.equal("PROD" in fromProd.env, false);

  const compose = resolveTarget({
    options: parseOptions({ composeFiles: [join(directory, "compose.yml")] }),
    env: { ARTIFLOW_PROD_ENV_FILE: "prod.env" },
    cwd: directory,
  });
  assert.equal(compose.kind, "compose");
  if (compose.kind !== "compose") return;
  assert.equal(compose.envFile, join(directory, "prod.env"));
  assert.equal(compose.env.PROD, "1");
});

test("a direct target ignores ARTIFLOW_PROD_ENV_FILE even when the named file is missing", () => {
  const directory = temporaryDirectory();
  const target = resolveTarget({
    options: parseOptions(),
    env: { ARTIFLOW_PROD_ENV_FILE: join(directory, "missing-host.env"), PROCESS_ONLY: "kept" },
    cwd: directory,
  });
  assert.equal(target.kind, "direct");
  if (target.kind !== "direct") return;
  assert.equal(target.envFile, undefined);
  assert.equal(target.env.PROCESS_ONLY, "kept");
});

test("an explicit target wins over the compose files", () => {
  const directory = temporaryDirectory();
  writeFileSync(join(directory, "docker-compose.prod.yml"), "services: {}\n");
  const options = parseOptions();
  options.target = "direct";
  const target = resolveTarget({ options, env: {}, cwd: directory });
  assert.equal(target.kind, "direct");
});

test("ARTI_TARGET and ARTI_COMPOSE_FILE choose the compose target", () => {
  const directory = temporaryDirectory();
  mkdirSync(join(directory, "nested"));
  writeFileSync(join(directory, "nested", ".env"), "ARTIFLOW_VERSION=2.0.0\n");
  const target = resolveTarget({
    options: parseOptions(),
    env: {
      ARTI_TARGET: "compose",
      ARTI_ENV_FILE: "nested/.env",
      ARTI_COMPOSE_FILE: "one.yml:two.yml",
    },
    cwd: directory,
  });
  assert.equal(target.kind, "compose");
  if (target.kind !== "compose") return;
  assert.equal(target.envFile, join(directory, "nested", ".env"));
  assert.deepEqual(target.composeFiles, [join(directory, "one.yml"), join(directory, "two.yml")]);
  assert.equal(target.projectDirectory, directory);
});

test("a missing explicitly named env file is a configuration failure", () => {
  const directory = temporaryDirectory();
  const target = resolveTarget({
    options: parseOptions({ envFile: join(directory, "absent.env") }),
    env: {},
    cwd: directory,
  });
  assert.equal(target.kind, "failed");
  if (target.kind !== "failed") return;
  assert.equal(target.exit, EXIT.config);
  assert.match(target.message, /does not exist/);
});

test("a direct target merges the env file without overriding the process", () => {
  const directory = temporaryDirectory();
  writeFileSync(join(directory, ".env.local"), "DATABASE_URL=postgres://file/db\nONLY_FILE=file\n");
  const target = resolveTarget({
    options: parseOptions(),
    env: { DATABASE_URL: "postgres://process/db" },
    cwd: directory,
  });
  assert.equal(target.kind, "direct");
  if (target.kind !== "direct") return;
  assert.equal(target.env.DATABASE_URL, "postgres://process/db");
  assert.equal(target.env.ONLY_FILE, "file");
});

function parseOptions(overrides: Partial<GlobalOptions> = {}): GlobalOptions {
  return {
    json: false,
    composeFiles: [],
    help: false,
    ...overrides,
  };
}

test("forwardToApi uses exec when api runs, drops host options and env file values", async () => {
  const target: ComposeTarget = {
    kind: "compose",
    envFile: "/secret/env",
    composeFiles: ["/compose/a.yml", "/compose/b.yml"],
    projectDirectory: "/project",
    checkout: false,
    env: { TARGET_SECRET: "top-secret-value", ARTIFLOW_VERSION: "0.9.0" },
    cwd: "/project",
  };
  const runner = fakeRunner((call) => {
    if (call.args.includes("ps")) return { code: 0, stdout: "container-id\n" };
    return { code: 0 };
  });
  const io = fakeIo({ env: { HOST_VALUE: "host-secret" } });
  const code = await forwardToApi(
    target,
    runner,
    [
      "--target",
      "compose",
      "--env-file",
      "/other/env",
      "--compose-file",
      "/other/compose.yml",
      "--project-directory",
      "/other",
      "--json",
      "admin",
      "grant",
      "person@example.com",
    ],
    io,
  );
  assert.equal(code, 0);
  assert.deepEqual(runner.calls[0]?.args, [...composeBaseArgs(target), "ps", "-q", "api"]);
  assert.deepEqual(runner.calls[1]?.args, [
    ...composeBaseArgs(target),
    "exec",
    "-T",
    "api",
    "arti",
    "--target",
    "direct",
    "--json",
    "admin",
    "grant",
    "person@example.com",
  ]);
  const allArguments = runner.calls.flatMap((call) => call.args).join(" ");
  assert.equal(allArguments.includes("top-secret-value"), false);
  assert.equal(allArguments.includes("host-secret"), false);
  assert.equal(runner.calls[1]?.options?.env?.TARGET_SECRET, undefined);
  assert.equal(runner.calls[1]?.options?.env?.ARTIFLOW_VERSION, undefined);
  assert.equal(runner.calls[0]?.options?.env?.TARGET_SECRET, undefined);
  assert.equal(runner.calls[1]?.options?.env?.HOST_VALUE, "host-secret");
  assert.equal(runner.calls[1]?.options?.stdio, "inherit");
});

test("forwardToApi runs a one-off container when api is stopped", async () => {
  const target: ComposeTarget = {
    kind: "compose",
    envFile: "/env",
    composeFiles: ["/compose.yml"],
    projectDirectory: "/project",
    checkout: false,
    env: {},
    cwd: "/project",
  };
  const runner = fakeRunner((call) => (call.args.includes("ps") ? { code: 0, stdout: "" } : { code: 0 }));
  const code = await forwardToApi(target, runner, ["version", "--json"], fakeIo());
  assert.equal(code, 0);
  assert.deepEqual(runner.calls[1]?.args, [
    ...composeBaseArgs(target),
    "run",
    "--rm",
    "--no-deps",
    "-T",
    "api",
    "arti",
    "--target",
    "direct",
    "version",
    "--json",
  ]);
});

test("forwardToApi passes only the process environment to docker", async () => {
  const target: ComposeTarget = {
    kind: "compose",
    envFile: "/env",
    composeFiles: ["/compose.yml"],
    projectDirectory: "/project",
    checkout: false,
    env: { FILE_SECRET: "file-secret", ARTIFLOW_VERSION: "0.9.0" },
    cwd: "/project",
  };
  const runner = fakeRunner((call) => (call.args.includes("ps") ? { code: 0, stdout: "container-id\n" } : { code: 0 }));
  await forwardToApi(target, runner, ["version"], fakeIo({ env: { HOST_SECRET: "host-secret" } }));
  for (const call of runner.calls) {
    assert.equal(call.options?.env?.FILE_SECRET, undefined);
    assert.equal(call.options?.env?.ARTIFLOW_VERSION, undefined);
    assert.equal(call.options?.env?.HOST_SECRET, "host-secret");
  }
});

test("forwardToApi maps a missing docker and a missing arti to exit 4", async () => {
  const target: ComposeTarget = {
    kind: "compose",
    envFile: "/env",
    composeFiles: ["/compose.yml"],
    projectDirectory: "/project",
    checkout: false,
    env: {},
    cwd: "/project",
  };
  const noDocker = fakeIo();
  const noDockerCode = await forwardToApi(
    target,
    fakeRunner(() => ({ code: 127 })),
    ["version"],
    noDocker,
  );
  assert.equal(noDockerCode, EXIT.unavailable);
  assert.deepEqual(noDocker.err, ["arti: docker is not available on this host."]);

  const noArti = fakeIo();
  const noArtiRunner = fakeRunner((call) =>
    call.args.includes("ps") ? { code: 0, stdout: "container-id\n" } : { code: 127 },
  );
  const noArtiCode = await forwardToApi(target, noArtiRunner, ["version"], noArti);
  assert.equal(noArtiCode, EXIT.unavailable);
  assert.deepEqual(noArti.err, ["arti: the api image has no arti command; deploy a release that ships it."]);
});

test("the real runner resolves a missing binary to code 127", async () => {
  const result = await realRunner().run("arti-definitely-missing-binary", [], { stdio: "capture" });
  assert.equal(result.code, 127);
});

test("the real runner streams stdoutFile without buffering stdout", async () => {
  const file = join(temporaryDirectory(), "dump.bin");
  const script = 'process.stdout.write("x".repeat(300000))';
  const result = await realRunner().run(process.execPath, ["-e", script], { stdio: "capture", stdoutFile: file });
  assert.equal(result.code, 0);
  assert.equal(result.stdout, "");
  assert.equal(statSync(file).size, 300000);
});

test("the real runner reports a stdoutFile write error", async () => {
  const file = join(temporaryDirectory(), "missing", "dump.bin");
  const result = await realRunner().run(process.execPath, ["-e", 'process.stdout.write("data")'], {
    stdio: "capture",
    stdoutFile: file,
  });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /ENOENT|no such file/i);
});

test("composeBaseArgs puts the project directory and each compose file", () => {
  const target: ComposeTarget = {
    kind: "compose",
    envFile: "/env",
    composeFiles: ["/a.yml", "/b.yml"],
    projectDirectory: "/project",
    checkout: false,
    env: {},
    cwd: "/project",
  };
  assert.deepEqual(composeBaseArgs(target), [
    "compose",
    "--project-directory",
    "/project",
    "--env-file",
    "/env",
    "-f",
    "/a.yml",
    "-f",
    "/b.yml",
  ]);
});

test("config validate prints only the described database and the driver", async () => {
  const directory = temporaryDirectory();
  const envFile = join(directory, ".env.prod");
  writeFileSync(
    envFile,
    [
      "NODE_ENV=development",
      "DATABASE_URL=postgres://person:hunter2@db.example.com:5432/artiflow",
      `ARTIFLOW_AUTH_SECRET=${SECRET}`,
      "ARTIFLOW_STORAGE_DRIVER=local",
      "ARTIFLOW_STORAGE_LOCAL_ROOT=/var/lib/artiflow/storage",
    ].join("\n"),
  );
  const io = fakeIo({ cwd: directory });
  const code = await runArti(["config", "validate", "--env-file", envFile], {
    io,
    runner: fakeRunner(() => ({ code: 0 })),
  });
  assert.equal(code, EXIT.ok);
  assert.deepEqual(io.out, ["configuration is valid", "database db.example.com:5432/artiflow", "storage local"]);
  assert.equal(io.out.join("\n").includes("person"), false);
  assert.equal(io.out.join("\n").includes("hunter2"), false);
  assert.deepEqual(io.err, []);
});

test("version prints the release and the api label with a compose target", async () => {
  const directory = temporaryDirectory();
  const envFile = join(directory, ".env.prod");
  const composeFile = join(directory, "compose.yml");
  writeFileSync(envFile, "ARTIFLOW_VERSION=0.9.0\n");
  writeFileSync(composeFile, "services: {}\n");
  const runner = fakeRunner((call) => {
    if (call.args.includes("ps")) return { code: 0, stdout: "container-id\n" };
    if (call.args[0] === "inspect") return { code: 0, stdout: "0.9.0\n" };
    return { code: 0 };
  });
  const io = fakeIo({ cwd: directory, env: { ARTIFLOW_BUILD_VERSION: "1.2.3" } });
  const code = await runArti(["version", "--target", "compose", "--env-file", envFile, "--compose-file", composeFile], {
    io,
    runner,
  });
  assert.equal(code, EXIT.ok);
  assert.deepEqual(io.out, ["arti 1.2.3", "release 0.9.0", "api 0.9.0"]);
});

test("version reports an unset release and a stopped api", async () => {
  const directory = temporaryDirectory();
  const envFile = join(directory, ".env.prod");
  const composeFile = join(directory, "compose.yml");
  writeFileSync(envFile, "NODE_ENV=production\n");
  writeFileSync(composeFile, "services: {}\n");
  const io = fakeIo({ cwd: directory });
  const code = await runArti(
    ["version", "--target", "compose", "--env-file", envFile, "--compose-file", composeFile, "--json"],
    { io, runner: fakeRunner((call) => (call.args.includes("ps") ? { code: 0, stdout: "" } : { code: 0 })) },
  );
  assert.equal(code, EXIT.ok);
  assert.equal(io.out.length, 1);
  assert.deepEqual(JSON.parse(io.out[0] ?? ""), {
    ok: true,
    command: "version",
    result: { cli: "dev", release: "unset", api: "not running" },
  });
});

test("a global option without a value exits 2 through runArti", async () => {
  const io = fakeIo({ cwd: temporaryDirectory() });
  const code = await runArti(["version", "--env-file"], { io, runner: fakeRunner(() => ({ code: 0 })) });
  assert.equal(code, EXIT.usage);
  assert.match(io.err[0] ?? "", /--env-file requires a value/);
});
