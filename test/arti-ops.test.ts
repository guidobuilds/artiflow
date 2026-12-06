import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, test } from "node:test";

import {
  projectName,
  parseDockerPs,
  validVersion,
  waitForApiHealthy,
  writeVersionToEnvFile,
} from "../apps/api/src/cli/commands/deploy.ts";
import { composeBaseArgs } from "../apps/api/src/cli/core/compose.ts";
import { EXIT } from "../apps/api/src/cli/core/exit-codes.ts";
import type { Io } from "../apps/api/src/cli/core/io.ts";
import type { RunOptions, Runner } from "../apps/api/src/cli/core/runner.ts";
import type { ComposeTarget } from "../apps/api/src/cli/core/target.ts";
import { libpqEnv } from "../apps/api/src/cli/ops/postgres.ts";
import { runArti } from "../apps/api/src/cli/run.ts";

type FakeIo = Io & { out: string[]; err: string[]; answers: string[]; prompts: string[] };

function fakeIo(overrides: Partial<Io> = {}): FakeIo {
  const out: string[] = [];
  const err: string[] = [];
  const answers: string[] = [];
  return {
    out,
    err,
    answers,
    prompts: err,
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
      if (options?.stdoutFile !== undefined) {
        writeFileSync(options.stdoutFile, result.stdout ?? "", { mode: 0o600 });
        chmodSync(options.stdoutFile, 0o600);
      }
      return { code: result.code, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
    },
  };
}

const temporaryDirectories: string[] = [];

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "arti-ops-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop();
    if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
  }
});

const SECRET = "hunter2-secret-value";
const DATABASE_SECRET_VALUE = `postgres://person:${SECRET}@postgres:5432/artiflow?sslmode=disable`;

const INSPECT = JSON.stringify([
  {
    Config: { Image: "ghcr.io/guidobuilds/artiflow-api:0.9.0" },
    State: { Status: "running", Running: true, Health: { Status: "healthy" } },
    NetworkSettings: { Networks: { "artiflow-prod-net": {} } },
  },
]);

type StackOptions = { checkout?: boolean; name?: string; env?: Record<string, string> };

type Stack = { directory: string; envFile: string; composeFile: string; target: ComposeTarget };

function stack(options: StackOptions = {}): Stack {
  const directory = temporaryDirectory();
  const envFile = join(directory, "stack.env");
  const composeFile = join(directory, "compose.yml");
  const values: Record<string, string> = {
    ARTIFLOW_VERSION: "0.9.0",
    DATABASE_URL: DATABASE_SECRET_VALUE,
    ARTIFLOW_STORAGE_DRIVER: "local",
    ARTIFLOW_STORAGE_LOCAL_ROOT: "/var/lib/artiflow/storage",
    SECRET_TOKEN: "another-secret-token",
    ...options.env,
  };
  writeFileSync(
    envFile,
    Object.entries(values)
      .map(([name, value]) => `${name}=${value}`)
      .join("\n") + "\n",
  );
  writeFileSync(
    composeFile,
    `${options.name === undefined ? "name: artiflow" : `name: ${options.name}`}\nservices: {}\n`,
  );
  writeFileSync(
    join(directory, "arti.json"),
    JSON.stringify({
      envFile,
      composeFiles: [composeFile],
      projectDirectory: directory,
      checkout: options.checkout ?? false,
      backupDirectory: join(directory, "backups"),
    }),
  );
  const target: ComposeTarget = {
    kind: "compose",
    envFile,
    composeFiles: [composeFile],
    projectDirectory: directory,
    checkout: options.checkout ?? false,
    env: values,
    cwd: directory,
  };
  return { directory, envFile, composeFile, target };
}

function baseOf(value: ComposeTarget): string[] {
  return composeBaseArgs(value);
}

function isPsApi(call: RunnerCall): boolean {
  return call.args.includes("ps") && call.args.includes("api");
}

function wordsOf(call: RunnerCall): string {
  return call.args.join(" ");
}

type ScriptOptions = {
  running?: boolean;
  count?: string;
  customize?: (call: RunnerCall) => { code: number; stdout?: string } | undefined;
};

function dockerScript(options: ScriptOptions = {}) {
  return (call: RunnerCall): { code: number; stdout?: string; stderr?: string } => {
    const custom = options.customize?.(call);
    if (custom !== undefined) return custom;
    const args = call.args;
    if (args[0] === "inspect" && args[1] === "--format") return { code: 0, stdout: "healthy\n" };
    if (args[0] === "inspect")
      return {
        code: 0,
        stdout:
          options.running === false
            ? JSON.stringify([
                {
                  Config: { Image: "ghcr.io/guidobuilds/artiflow-api:0.9.0" },
                  State: { Status: "exited", Running: false },
                  NetworkSettings: { Networks: { "artiflow-prod-net": {} } },
                },
              ])
            : INSPECT,
      };
    if (isPsApi(call)) return { code: 0, stdout: "api-container-id\n" };
    if (args.includes("bun")) return { code: 0, stdout: "160004\n" };
    if (args.some((arg) => arg.includes("psql"))) return { code: 0, stdout: `${options.count ?? "0"}\n` };
    if (args.some((arg) => arg.includes("pg_dump"))) return { code: 0, stdout: "dump-bytes" };
    if (args[0] === "run" && args.includes("tar")) return { code: 0, stdout: "tar-bytes" };
    if (args.includes("--format") && args.includes("json")) return { code: 0, stdout: "[]" };
    return { code: 0 };
  };
}

function argvHasSecret(calls: RunnerCall[]): string | null {
  for (const call of calls) {
    const text = call.args.join(" ");
    for (const value of [SECRET, "another-secret-token", DATABASE_SECRET_VALUE]) {
      if (text.includes(value)) return text;
    }
  }
  return null;
}

test("deploy up with --version rewrites the env file and follows the step order", async () => {
  const prepared = stack();
  const originalMode = statSync(prepared.envFile).mode & 0o777;
  const io = fakeIo({ cwd: prepared.directory });
  const runner = fakeRunner(dockerScript());
  const code = await runArti(["deploy", "up", "--version", "1.0.0", "--yes"], { io, runner });
  assert.equal(code, EXIT.ok);
  const base = baseOf(prepared.target);
  assert.deepEqual(
    runner.calls.map((call) => call.args),
    [
      [...base, "pull"],
      [...base, "up", "-d"],
      [...base, "ps", "-q", "api"],
      [
        "inspect",
        "--format",
        "{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}",
        "api-container-id",
      ],
      ["image", "prune", "-f"],
    ],
  );
  assert.equal(runner.calls[0]?.options?.stdio, "inherit");
  const rewritten = readFileSync(prepared.envFile, "utf8");
  assert.match(rewritten, /^ARTIFLOW_VERSION=1\.0\.0$/m);
  assert.match(rewritten, /^DATABASE_URL=/m);
  assert.equal(rewritten.includes("ARTIFLOW_STORAGE_DRIVER=local"), true);
  assert.deepEqual(io.out, [
    "release 1.0.0",
    "pulled images",
    "started the stack",
    "api is healthy",
    "pruned unused images",
  ]);
  const copy = `${prepared.envFile}.pre-1.0.0`;
  assert.equal(existsSync(copy), true);
  assert.equal(statSync(copy).mode & 0o777, 0o600);
  assert.equal(statSync(prepared.envFile).mode & 0o777, originalMode);
});

test("deploy up without --version takes the env version, skips the pull and passes services", async () => {
  const prepared = stack();
  const io = fakeIo({ cwd: prepared.directory });
  const runner = fakeRunner(dockerScript());
  const code = await runArti(["deploy", "up", "--no-pull", "--yes", "api", "web"], { io, runner });
  assert.equal(code, EXIT.ok);
  const base = baseOf(prepared.target);
  assert.equal(
    runner.calls.some((call) => call.args.includes("pull")),
    false,
  );
  assert.deepEqual(runner.calls[0]?.args, [...base, "up", "-d", "api", "web"]);
  assert.equal(existsSync(`${prepared.envFile}.pre-0.9.0`), false);
});

test("deploy up asks before any state change", async () => {
  const prepared = stack();
  const before = readFileSync(prepared.envFile, "utf8");
  const io = fakeIo({ cwd: prepared.directory });
  const runner = fakeRunner(dockerScript());
  const code = await runArti(["deploy", "up", "--version", "1.0.0"], { io, runner });
  assert.equal(code, EXIT.notConfirmed);
  assert.equal(io.err[0], "arti deploy up: type 1.0.0 to confirm the deploy of 1.0.0:");
  assert.equal(runner.calls.length, 0);
  assert.equal(readFileSync(prepared.envFile, "utf8"), before);
  assert.equal(existsSync(`${prepared.envFile}.pre-1.0.0`), false);
});

test("deploy up with a dirty checkout refuses before any change", async () => {
  const prepared = stack({ checkout: true });
  const before = readFileSync(prepared.envFile, "utf8");
  const io = fakeIo({ cwd: prepared.directory });
  const runner = fakeRunner((call) =>
    call.command === "git" && call.args.includes("status") ? { code: 0, stdout: " M apps/api/x.ts\n" } : { code: 0 },
  );
  const code = await runArti(["deploy", "up", "--version", "1.0.0", "--yes"], { io, runner });
  assert.equal(code, EXIT.refused);
  assert.match(io.err.join("\n"), /has local changes/);
  assert.equal(readFileSync(prepared.envFile, "utf8"), before);
  assert.equal(
    runner.calls.some((call) => call.command === "docker"),
    false,
  );
});

test("deploy up with checkout fetches and checks out before pulling", async () => {
  const prepared = stack({ checkout: true });
  const io = fakeIo({ cwd: prepared.directory });
  const runner = fakeRunner(dockerScript());
  const code = await runArti(["deploy", "up", "--version", "1.0.0", "--yes"], { io, runner });
  assert.equal(code, EXIT.ok);
  const gitCalls = runner.calls.filter((call) => call.command === "git").map((call) => call.args);
  assert.deepEqual(gitCalls, [
    ["-C", prepared.directory, "status", "--porcelain"],
    ["-C", prepared.directory, "fetch", "--tags"],
    ["-C", prepared.directory, "checkout", "--detach", "v1.0.0"],
  ]);
  const pullIndex = runner.calls.findIndex((call) => call.args.includes("pull"));
  const checkoutIndex = runner.calls.findIndex((call) => call.args.includes("checkout"));
  assert.equal(checkoutIndex < pullIndex, true);
});

test("deploy up with --backup runs the dump before starting the stack", async () => {
  const prepared = stack();
  const io = fakeIo({ cwd: prepared.directory });
  const runner = fakeRunner(dockerScript());
  const code = await runArti(["deploy", "up", "--backup", "--yes"], { io, runner });
  assert.equal(code, EXIT.ok);
  const calls = runner.calls.map((call) => call.args);
  const dumpIndex = calls.findIndex((args) => args.some((arg) => arg.includes("pg_dump")));
  const upIndex = calls.findIndex((args) => args.includes("up"));
  assert.equal(dumpIndex >= 0 && dumpIndex < upIndex, true);
  assert.equal(
    calls.some((args) => args.includes("pull")),
    true,
  );
  const dumps = runner.calls
    .filter((call) => call.options?.stdoutFile !== undefined)
    .map((call) => call.options?.stdoutFile ?? "");
  assert.equal(dumps.length, 1);
  assert.equal(dumps[0]?.endsWith("artiflow-20260101T000000Z.dump"), true);
});

test("deploy up refuses an invalid version and a missing version", async () => {
  const prepared = stack();
  const io = fakeIo({ cwd: prepared.directory });
  const runner = fakeRunner(dockerScript());
  assert.equal(await runArti(["deploy", "up", "--version", "latest", "--yes"], { io, runner }), EXIT.usage);

  const missing = stack({ env: { ARTIFLOW_VERSION: "" } });
  const missingIo = fakeIo({ cwd: missing.directory });
  const missingCode = await runArti(["deploy", "up", "--yes"], { io: missingIo, runner: fakeRunner(dockerScript()) });
  assert.equal(missingCode, EXIT.config);
  assert.match(missingIo.err.join("\n"), /no release version is set/);
});

test("deploy build adds the build compose file and confirms the version", async () => {
  const prepared = stack();
  const io = fakeIo({ cwd: prepared.directory });
  const runner = fakeRunner(dockerScript());
  assert.equal(await runArti(["deploy", "build"], { io, runner }), EXIT.notConfirmed);
  assert.equal(io.err[0], "arti deploy build: type 0.9.0 to confirm the build of 0.9.0:");
  io.err.length = 0;
  const code = await runArti(["deploy", "build", "--yes"], { io, runner });
  assert.equal(code, EXIT.ok);
  assert.deepEqual(runner.calls[0]?.args, [
    ...baseOf(prepared.target),
    "-f",
    join(prepared.directory, "docker-compose.build.yml"),
    "up",
    "-d",
    "--build",
  ]);
});

test("deploy down confirms the project name and never removes volumes", async () => {
  const prepared = stack({ name: "artiflow-stage" });
  const io = fakeIo({ cwd: prepared.directory });
  const runner = fakeRunner(dockerScript());
  assert.equal(await runArti(["deploy", "down"], { io, runner }), EXIT.notConfirmed);
  assert.equal(io.err[0], "arti deploy down: type artiflow-stage to confirm stopping the stack:");
  assert.equal(runner.calls.length, 0);
  io.err.length = 0;
  assert.equal(await runArti(["deploy", "down", "--yes"], { io, runner }), EXIT.ok);
  assert.deepEqual(runner.calls[0]?.args, [...baseOf(prepared.target), "down"]);
  assert.equal(runner.calls[0]?.args.includes("-v"), false);
});

test("deploy logs inherits stdio and refuses json", async () => {
  const prepared = stack();
  const io = fakeIo({ cwd: prepared.directory });
  const runner = fakeRunner(dockerScript());
  assert.equal(await runArti(["deploy", "logs", "api"], { io, runner }), EXIT.ok);
  assert.deepEqual(runner.calls[0]?.args, [...baseOf(prepared.target), "logs", "api"]);
  assert.equal(runner.calls[0]?.options?.stdio, "inherit");

  const jsonIo = fakeIo({ cwd: prepared.directory });
  assert.equal(await runArti(["deploy", "logs", "--json"], { io: jsonIo, runner }), EXIT.usage);
});

test("deploy status parses both docker ps json shapes", async () => {
  const row = { Service: "api", State: "running", Health: "healthy", Image: "ghcr.io/guidobuilds/artiflow-api:0.9.0" };
  assert.deepEqual(parseDockerPs(JSON.stringify([row])), [
    {
      service: "api",
      state: "running",
      health: "healthy",
      image: "ghcr.io/guidobuilds/artiflow-api:0.9.0",
    },
  ]);
  assert.deepEqual(parseDockerPs(`${JSON.stringify(row)}\n${JSON.stringify({ ...row, Service: "web" })}`).length, 2);

  const prepared = stack();
  const io = fakeIo({ cwd: prepared.directory });
  const runner = fakeRunner((call) =>
    call.args.includes("--format")
      ? { code: 0, stdout: JSON.stringify([row, { ...row, Service: "web", Health: "" }]) }
      : { code: 0 },
  );
  const code = await runArti(["deploy", "status"], { io, runner });
  assert.equal(code, EXIT.ok);
  assert.equal(io.out.length, 2);
  assert.match(io.out[0] ?? "", /^api running healthy /);
  assert.match(io.out[1] ?? "", /^web running /);
});

test("deploy status against missing docker is exit 4", async () => {
  const prepared = stack();
  const io = fakeIo({ cwd: prepared.directory });
  const code = await runArti(["deploy", "status"], {
    io,
    runner: fakeRunner(() => ({ code: 127 })),
  });
  assert.equal(code, EXIT.unavailable);
  assert.match(io.err.join("\n"), /docker is not available/);
});

test("db migrate in compose runs the migrate service and maps failures", async () => {
  const prepared = stack();
  const io = fakeIo({ cwd: prepared.directory });
  const runner = fakeRunner(dockerScript());
  assert.equal(await runArti(["db", "migrate"], { io, runner }), EXIT.ok);
  assert.deepEqual(runner.calls[0]?.args, [...baseOf(prepared.target), "run", "--rm", "migrate"]);
  assert.equal(runner.calls[0]?.options?.stdio, "inherit");

  const failedIo = fakeIo({ cwd: prepared.directory });
  assert.equal(
    await runArti(["db", "migrate"], { io: failedIo, runner: fakeRunner(() => ({ code: 1 })) }),
    EXIT.stepFailed,
  );
  const missingIo = fakeIo({ cwd: prepared.directory });
  assert.equal(
    await runArti(["db", "migrate"], { io: missingIo, runner: fakeRunner(() => ({ code: 127 })) }),
    EXIT.unavailable,
  );
});

test("db migrate direct refuses a remote database without the allow flag", async () => {
  const directory = temporaryDirectory();
  const io = fakeIo({
    cwd: directory,
    env: { DATABASE_URL: "postgres://db.example.com:5432/artiflow" },
  });
  const code = await runArti(["db", "migrate", "--target", "direct"], {
    io,
    runner: fakeRunner(() => ({ code: 0 })),
  });
  assert.equal(code, EXIT.config);
  assert.match(io.err.join("\n"), /Refusing to migrate a non-loopback database/);
});

test("db migrate direct reports an unreachable loopback database as exit 4", async () => {
  const directory = temporaryDirectory();
  const io = fakeIo({ cwd: directory, env: { DATABASE_URL: "postgres://127.0.0.1:1/artiflow" } });
  const code = await runArti(["db", "migrate", "--target", "direct"], {
    io,
    runner: fakeRunner(() => ({ code: 0 })),
  });
  assert.equal(code, EXIT.unavailable);
  assert.match(io.err.join("\n"), /is not reachable/);
});

test("backup writes a dump and a storage archive with private modes", async () => {
  const prepared = stack();
  const old = join(prepared.directory, "backups", "artiflow-20200101T000000Z.dump");
  const oldStorage = join(prepared.directory, "backups", "artiflow-20200101T000000Z-storage.tar.gz");
  const unrelated = join(prepared.directory, "backups", "keep.txt");
  mkdirSync(join(prepared.directory, "backups"));
  for (const path of [old, oldStorage, unrelated]) writeFileSync(path, "old");
  const past = new Date("2020-01-01T00:00:00.000Z");
  for (const path of [old, oldStorage, unrelated]) utimesSync(path, past, past);

  const io = fakeIo({ cwd: prepared.directory });
  const runner = fakeRunner(dockerScript());
  const code = await runArti(["backup", "--storage", "--retain-days", "7", "--json"], { io, runner });
  assert.equal(code, EXIT.ok);
  const envelope = JSON.parse(io.out[0] ?? "") as {
    ok: boolean;
    result: {
      database: { path: string; bytes: number; sha256: string };
      storage: { driver: string; path: string };
      removed: string[];
    };
  };
  assert.equal(envelope.ok, true);
  const { database, storage, removed } = envelope.result;
  assert.equal(database.path, join(prepared.directory, "backups", "artiflow-20260101T000000Z.dump"));
  assert.equal(database.bytes, Buffer.byteLength("dump-bytes"));
  assert.equal(database.sha256.length, 64);
  assert.equal(storage.driver, "local");
  assert.equal(storage.path.endsWith("artiflow-20260101T000000Z-storage.tar.gz"), true);
  assert.deepEqual(removed.sort(), [old, oldStorage].sort());
  assert.equal(existsSync(old), false);
  assert.equal(existsSync(oldStorage), false);
  assert.equal(existsSync(unrelated), true);
  assert.equal(statSync(database.path).mode & 0o777, 0o600);
  assert.equal(statSync(storage.path).mode & 0o777, 0o600);
  assert.equal(statSync(join(prepared.directory, "backups")).mode & 0o777, 0o700);

  const dump = runner.calls.find((call) => call.args.some((arg) => arg.includes("pg_dump")));
  assert.deepEqual(dump?.args, [
    "run",
    "--rm",
    "--network",
    "artiflow-prod-net",
    "--volumes-from",
    "api-container-id:ro",
    "-e",
    "PGHOST",
    "-e",
    "PGPORT",
    "-e",
    "PGUSER",
    "-e",
    "PGPASSWORD",
    "-e",
    "PGDATABASE",
    "-e",
    "PGSSLMODE",
    "postgres:16-alpine",
    "pg_dump",
    "-Fc",
    "--no-owner",
  ]);
  assert.equal(dump?.options?.env?.PGHOST, "postgres");
  assert.equal(dump?.options?.env?.PGPORT, "5432");
  assert.equal(dump?.options?.env?.PGUSER, "person");
  assert.equal(dump?.options?.env?.PGPASSWORD, SECRET);
  assert.equal(dump?.options?.env?.PGDATABASE, "artiflow");
  assert.equal(dump?.options?.env?.PGSSLMODE, "disable");
  assert.equal(dump?.options?.env?.DATABASE_URL, undefined);
  const archive = runner.calls.find((call) => call.args[0] === "run" && call.args.includes("tar"));
  assert.deepEqual(archive?.args, [
    "run",
    "--rm",
    "--volumes-from",
    "api-container-id:ro",
    "--entrypoint",
    "tar",
    "ghcr.io/guidobuilds/artiflow-api:0.9.0",
    "czf",
    "-",
    "-C",
    "/var/lib/artiflow/storage",
    ".",
  ]);
  assert.equal(argvHasSecret(runner.calls), null);
});

test("backup refuses a stopped api without an image and accepts --pg-image", async () => {
  const prepared = stack();
  const stoppedIo = fakeIo({ cwd: prepared.directory });
  const stoppedCode = await runArti(["backup"], {
    io: stoppedIo,
    runner: fakeRunner(dockerScript({ running: false })),
  });
  assert.equal(stoppedCode, EXIT.config);
  assert.match(stoppedIo.err.join("\n"), /--pg-image/);

  const io = fakeIo({ cwd: prepared.directory });
  const runner = fakeRunner(dockerScript({ running: false }));
  const code = await runArti(["backup", "--pg-image", "postgres:15-alpine"], { io, runner });
  assert.equal(code, EXIT.ok);
  assert.equal(
    runner.calls.some((call) => call.args.includes("bun")),
    false,
  );
  assert.equal(
    runner.calls.some((call) => call.args.includes("postgres:15-alpine")),
    true,
  );
});

test("backup reports the s3 driver without writing an archive", async () => {
  const prepared = stack({ env: { ARTIFLOW_STORAGE_DRIVER: "s3" } });
  const io = fakeIo({ cwd: prepared.directory });
  const runner = fakeRunner(dockerScript());
  const code = await runArti(["backup", "--storage", "--json"], { io, runner });
  assert.equal(code, EXIT.ok);
  const envelope = JSON.parse(io.out[0] ?? "") as {
    result: { storage: { driver: string; included: boolean; reason: string } };
  };
  assert.deepEqual(envelope.result.storage, {
    driver: "s3",
    included: false,
    reason: "back up the bucket with your provider's tools",
  });
  assert.equal(
    runner.calls.some((call) => call.args.includes("tar")),
    false,
  );
});

test("backup removes a partial dump and a partial archive on failure", async () => {
  const prepared = stack();
  const dumpIo = fakeIo({ cwd: prepared.directory });
  const dumpCode = await runArti(["backup"], {
    io: dumpIo,
    runner: fakeRunner(
      dockerScript({
        customize: (call) => (call.args.some((arg) => arg.includes("pg_dump")) ? { code: 1 } : undefined),
      }),
    ),
  });
  assert.equal(dumpCode, EXIT.stepFailed);
  assert.equal(existsSync(join(prepared.directory, "backups", "artiflow-20260101T000000Z.dump")), false);

  const archiveIo = fakeIo({ cwd: prepared.directory });
  const archiveCode = await runArti(["backup", "--storage"], {
    io: archiveIo,
    runner: fakeRunner(
      dockerScript({
        customize: (call) => (call.args[0] === "run" && call.args.includes("tar") ? { code: 1 } : undefined),
      }),
    ),
  });
  assert.equal(archiveCode, EXIT.stepFailed);
  assert.equal(existsSync(join(prepared.directory, "backups", "artiflow-20260101T000000Z-storage.tar.gz")), false);
});

test("backup without an api container is exit 4 with a deploy hint", async () => {
  const prepared = stack();
  const io = fakeIo({ cwd: prepared.directory });
  const code = await runArti(["backup"], {
    io,
    runner: fakeRunner((call) => (isPsApi(call) ? { code: 0, stdout: "" } : { code: 0 })),
  });
  assert.equal(code, EXIT.unavailable);
  assert.deepEqual(io.err, ["arti backup: the api container does not exist; deploy the stack first."]);
});

test("restore refuses a missing dump, a missing container and a non-empty database", async () => {
  const prepared = stack();
  const noArgument = fakeIo({ cwd: prepared.directory });
  assert.equal(await runArti(["restore"], { io: noArgument, runner: fakeRunner(dockerScript()) }), EXIT.usage);

  const missingDump = fakeIo({ cwd: prepared.directory });
  assert.equal(
    await runArti(["restore", "absent.dump"], { io: missingDump, runner: fakeRunner(dockerScript()) }),
    EXIT.config,
  );

  const dumpPath = join(prepared.directory, "db.dump");
  writeFileSync(dumpPath, "dump");
  const noApi = fakeIo({ cwd: prepared.directory });
  assert.equal(
    await runArti(["restore", dumpPath, "--yes"], {
      io: noApi,
      runner: fakeRunner((call) => (isPsApi(call) ? { code: 0, stdout: "" } : { code: 0 })),
    }),
    EXIT.unavailable,
  );

  const nonEmpty = fakeIo({ cwd: prepared.directory });
  const runner = fakeRunner(dockerScript({ count: "4" }));
  const code = await runArti(["restore", dumpPath], { io: nonEmpty, runner });
  assert.equal(code, EXIT.refused);
  assert.deepEqual(nonEmpty.err, [
    "arti restore: the database artiflow on postgres:5432 is not empty; restore into an empty database or pass --clean to replace its contents.",
  ]);
  assert.equal(
    runner.calls.some((call) => call.args.includes("stop")),
    false,
  );
});

test("restore with a wrong answer changes nothing", async () => {
  const prepared = stack();
  const dumpPath = join(prepared.directory, "db.dump");
  writeFileSync(dumpPath, "dump");
  const io = fakeIo({ cwd: prepared.directory });
  io.answers.push("wrong");
  const runner = fakeRunner(dockerScript());
  const code = await runArti(["restore", dumpPath], { io, runner });
  assert.equal(code, EXIT.notConfirmed);
  assert.match(io.err.join("\n"), /type artiflow to confirm the restore into artiflow on postgres:5432:/);
  assert.equal(
    runner.calls.some((call) => call.args.includes("stop")),
    false,
  );
});

test("restore with --clean follows stop, pg_restore, migrate, start and restores storage", async () => {
  const prepared = stack();
  const dumpPath = join(prepared.directory, "db.dump");
  const tarPath = join(prepared.directory, "storage.tar.gz");
  writeFileSync(dumpPath, "dump");
  writeFileSync(tarPath, "tar");
  const io = fakeIo({ cwd: prepared.directory });
  io.answers.push("artiflow");
  const runner = fakeRunner(dockerScript({ count: "2" }));
  const code = await runArti(["restore", dumpPath, "--storage", tarPath, "--clean"], { io, runner });
  assert.equal(code, EXIT.ok);
  const base = baseOf(prepared.target);
  const labels = runner.calls.map((call) => {
    if (call.args.includes("stop")) return "stop";
    if (call.args.some((arg) => arg.includes("pg_restore"))) return "pg_restore";
    if (call.args.includes("migrate")) return "migrate";
    if (call.args.includes("start")) return "start";
    if (call.args[0] === "run" && call.args.includes("tar")) return "storage";
    if (call.args.some((arg) => arg.includes("psql"))) return "empty-check";
    if (isPsApi(call)) return "discover";
    if (call.args[0] === "inspect") return "inspect";
    if (call.args.includes("bun")) return "version";
    return wordsOf(call);
  });
  assert.deepEqual(labels, [
    "discover",
    "inspect",
    "version",
    "empty-check",
    "stop",
    "pg_restore",
    "storage",
    "migrate",
    "start",
  ]);
  const restoreCall = runner.calls.find((call) => call.args.some((arg) => arg.includes("pg_restore")));
  assert.match(restoreCall?.args.join(" ") ?? "", /--clean --if-exists/);
  assert.equal(
    restoreCall?.args.some((arg) => arg === `-v`) && restoreCall?.args.includes(`${dumpPath}:/restore/db.dump:ro`),
    true,
  );
  assert.equal(restoreCall?.args.includes("--dbname=artiflow"), true);
  assert.equal(
    restoreCall?.args.some((arg) => arg.includes("DATABASE_URL")),
    false,
  );
  assert.equal(restoreCall?.options?.env?.PGPASSWORD, SECRET);
  assert.equal(restoreCall?.options?.env?.PGDATABASE, "artiflow");
  assert.equal(restoreCall?.options?.env?.PGSSLMODE, "disable");
  const emptyCheck = runner.calls.find((call) => call.args.includes("psql"));
  assert.deepEqual(emptyCheck?.args, [
    "run",
    "--rm",
    "--network",
    "artiflow-prod-net",
    "--volumes-from",
    "api-container-id:ro",
    "-e",
    "PGHOST",
    "-e",
    "PGPORT",
    "-e",
    "PGUSER",
    "-e",
    "PGPASSWORD",
    "-e",
    "PGDATABASE",
    "-e",
    "PGSSLMODE",
    "postgres:16-alpine",
    "psql",
    "-At",
    "-c",
    "select count(*) from pg_tables where schemaname not in ('pg_catalog','information_schema')",
  ]);
  assert.equal(emptyCheck?.args.includes("-d"), false);
  assert.equal(emptyCheck?.options?.env?.PGPASSWORD, SECRET);
  const storageCall = runner.calls.find((call) => call.args[0] === "run" && call.args.includes("tar"));
  assert.equal(storageCall?.args.includes(`${tarPath}:/restore/storage.tar.gz:ro`), true);
  assert.equal(storageCall?.args.includes("api-container-id"), true);
  assert.equal(storageCall?.args.includes("api-container-id:ro"), false);
  assert.equal(storageCall?.args.includes("root"), true);
  assert.equal(runner.calls.find((call) => call.args.includes("stop"))?.args.join(" "), `${base.join(" ")} stop api`);
  assert.equal(runner.calls.at(-1)?.args.join(" "), `${base.join(" ")} start api`);
  assert.equal(argvHasSecret(runner.calls), null);
});

test("restore leaves api stopped and says so when a step fails", async () => {
  const prepared = stack();
  const dumpPath = join(prepared.directory, "db.dump");
  writeFileSync(dumpPath, "dump");
  const io = fakeIo({ cwd: prepared.directory });
  const runner = fakeRunner(
    dockerScript({
      customize: (call) => (call.args.some((arg) => arg.includes("pg_restore")) ? { code: 1 } : undefined),
    }),
  );
  const code = await runArti(["restore", dumpPath, "--yes"], { io, runner });
  assert.equal(code, EXIT.stepFailed);
  assert.match(io.err.join("\n"), /the api service is stopped/);
  assert.equal(
    runner.calls.some((call) => call.args.includes("start")),
    false,
  );
});

test("restore refuses --storage with the s3 driver before the prompt", async () => {
  const prepared = stack({ env: { ARTIFLOW_STORAGE_DRIVER: "s3" } });
  const dumpPath = join(prepared.directory, "db.dump");
  const tarPath = join(prepared.directory, "storage.tar.gz");
  writeFileSync(dumpPath, "dump");
  writeFileSync(tarPath, "tar");
  const io = fakeIo({ cwd: prepared.directory });
  const runner = fakeRunner(dockerScript());
  const code = await runArti(["restore", dumpPath, "--storage", tarPath], { io, runner });
  assert.equal(code, EXIT.refused);
  assert.equal(io.err.length, 1);
  assert.equal(
    runner.calls.some((call) => call.args.includes("stop")),
    false,
  );
});

test("writeVersionToEnvFile keeps the mode, changes one line and never overwrites a copy", () => {
  const directory = temporaryDirectory();
  const envFile = join(directory, "app.env");
  writeFileSync(envFile, "FIRST=1\nARTIFLOW_VERSION=0.8.0\nLAST=3\n");
  chmodSync(envFile, 0o640);
  const first = writeVersionToEnvFile(envFile, "1.0.0", new Date("2026-01-01T00:00:00.000Z"));
  assert.equal(first, `${envFile}.pre-1.0.0`);
  assert.equal(statSync(first).mode & 0o777, 0o600);
  assert.equal(statSync(envFile).mode & 0o777, 0o640);
  assert.equal(readFileSync(first, "utf8"), "FIRST=1\nARTIFLOW_VERSION=0.8.0\nLAST=3\n");
  assert.equal(readFileSync(envFile, "utf8"), "FIRST=1\nARTIFLOW_VERSION=1.0.0\nLAST=3\n");

  const second = writeVersionToEnvFile(envFile, "1.0.0", new Date("2026-01-02T03:04:05.000Z"));
  assert.equal(second, `${envFile}.pre-1.0.0.20260102T030405Z`);
  assert.equal(readFileSync(first, "utf8"), "FIRST=1\nARTIFLOW_VERSION=0.8.0\nLAST=3\n");
});

test("writeVersionToEnvFile appends a missing version line", () => {
  const directory = temporaryDirectory();
  const envFile = join(directory, "app.env");
  writeFileSync(envFile, "FIRST=1\nLAST=3\n");
  writeVersionToEnvFile(envFile, "1.0.0", new Date("2026-01-01T00:00:00.000Z"));
  assert.equal(readFileSync(envFile, "utf8"), "FIRST=1\nLAST=3\nARTIFLOW_VERSION=1.0.0\n");
});

function namedTarget(
  directory: string,
  env: Record<string, string> = {},
): { target: ComposeTarget; base: string; overlay: string } {
  const base = join(directory, "docker-compose.prod.yml");
  const overlay = join(directory, "compose.arti-local.yml");
  writeFileSync(base, "name: artiflow\nservices: {}\n");
  writeFileSync(overlay, "name: arti-local\nservices: {}\n");
  return {
    base,
    overlay,
    target: {
      kind: "compose",
      envFile: join(directory, "stack.env"),
      composeFiles: [base, overlay],
      projectDirectory: directory,
      checkout: false,
      env,
      cwd: directory,
    },
  };
}

test("projectName lets the last compose file that declares a name win", () => {
  const directory = temporaryDirectory();
  const { target, overlay } = namedTarget(directory);
  assert.equal(projectName(target, {}), "arti-local");

  writeFileSync(overlay, "services: {}\n");
  assert.equal(projectName(target, {}), "artiflow");
});

test("projectName prefers COMPOSE_PROJECT_NAME from the process and then from the env file", () => {
  const directory = temporaryDirectory();
  const fromEnvFile = namedTarget(directory, { COMPOSE_PROJECT_NAME: "from-env-file" });
  assert.equal(projectName(fromEnvFile.target, { COMPOSE_PROJECT_NAME: "from-process" }), "from-process");
  assert.equal(projectName(fromEnvFile.target, {}), "from-env-file");
});

test("projectName falls back to the project directory basename", () => {
  const directory = temporaryDirectory();
  const base = join(directory, "docker-compose.prod.yml");
  const overlay = join(directory, "compose.arti-local.yml");
  writeFileSync(base, "services: {}\n");
  writeFileSync(overlay, "services: {}\n");
  assert.equal(
    projectName(
      {
        kind: "compose",
        envFile: join(directory, "env"),
        composeFiles: [base, overlay],
        projectDirectory: directory,
        checkout: false,
        env: {},
        cwd: directory,
      },
      {},
    ),
    basename(directory),
  );
});

test("validVersion accepts releases and rejects loose values", () => {
  assert.equal(validVersion("1.2.3"), true);
  assert.equal(validVersion("1.2.3-rc.1"), true);
  assert.equal(validVersion("01.2.3"), false);
  assert.equal(validVersion("latest"), false);
  assert.equal(validVersion("1.2"), false);
});

test("libpqEnv maps the database URL to libpq variables", () => {
  const result = libpqEnv(
    "postgres://us%40er:p%40ss%2Fword@db.example.com:6543/arti%20flow?sslmode=verify-full&sslrootcert=%2Fcerts%2Fca.pem&sslcert=%2Fcerts%2Fclient.pem&sslkey=%2Fcerts%2Fclient.key&sslcrl=%2Fcerts%2Froot.crl&application_name=arti&connect_timeout=5&options=-c%20search_path%3Dpublic&target_session_attrs=read-write&channel_binding=require&gssencmode=disable",
    "arti backup",
  );
  assert.equal("failure" in result, false);
  if ("failure" in result) return;
  assert.deepEqual(result.env, {
    PGHOST: "db.example.com",
    PGPORT: "6543",
    PGUSER: "us@er",
    PGPASSWORD: "p@ss/word",
    PGDATABASE: "arti flow",
    PGSSLMODE: "verify-full",
    PGSSLROOTCERT: "/certs/ca.pem",
    PGSSLCERT: "/certs/client.pem",
    PGSSLKEY: "/certs/client.key",
    PGSSLCRL: "/certs/root.crl",
    PGAPPNAME: "arti",
    PGCONNECT_TIMEOUT: "5",
    PGOPTIONS: "-c search_path=public",
    PGTARGETSESSIONATTRS: "read-write",
    PGCHANNELBINDING: "require",
    PGGSSENCMODE: "disable",
  });
});

test("libpqEnv defaults the port and omits absent credentials", () => {
  const result = libpqEnv("postgresql://person@localhost/artiflow", "arti backup");
  assert.equal("failure" in result, false);
  if ("failure" in result) return;
  assert.deepEqual(result.env, { PGHOST: "localhost", PGPORT: "5432", PGUSER: "person", PGDATABASE: "artiflow" });
});

test("libpqEnv refuses an unsupported query parameter without printing its value", () => {
  const result = libpqEnv("postgres://person:pw@db.example.com/artiflow?statement_timeout=987654", "arti backup");
  assert.equal("failure" in result, true);
  if (!("failure" in result) || result.failure.kind !== "failed") return assert.fail("expected a failure");
  assert.equal(result.failure.exit, EXIT.config);
  assert.match(result.failure.message, /unsupported query parameter "statement_timeout"/);
  assert.equal(result.failure.message.includes("987654"), false);
});

test("libpqEnv refuses an unparseable URL or another protocol without printing it", () => {
  const result = libpqEnv("not a postgres url", "arti restore");
  if (!("failure" in result) || result.failure.kind !== "failed") return assert.fail("expected a failure");
  assert.equal(result.failure.exit, EXIT.config);
  assert.equal(result.failure.message.includes("not a postgres url"), false);
  assert.equal(result.failure.message.includes("secret"), false);

  const protocol = libpqEnv("mysql://person:pw@db.example.com/artiflow", "arti restore");
  assert.equal("failure" in protocol, true);
});

test("waitForApiHealthy returns quickly on healthy and fails on the timeout without real waiting", async () => {
  const prepared = stack();
  const healthy = fakeRunner(dockerScript());
  assert.equal((await waitForApiHealthy(healthy, prepared.target, "arti deploy up")).kind, "ok");

  let sleepCalls = 0;
  const unhealthy = fakeRunner((call) =>
    call.args[0] === "inspect"
      ? { code: 0, stdout: "starting\n" }
      : isPsApi(call)
        ? { code: 0, stdout: "id\n" }
        : { code: 0 },
  );
  const outcome = await waitForApiHealthy(unhealthy, prepared.target, "arti deploy up", {
    timeoutMs: 0,
    intervalMs: 0,
    sleep: async () => {
      sleepCalls += 1;
    },
  });
  assert.equal(outcome.kind, "failed");
  assert.equal(sleepCalls, 0);
});

test("no env file value reaches any argv across deploy up, backup and restore", async () => {
  const prepared = stack();
  const dumpPath = join(prepared.directory, "db.dump");
  writeFileSync(dumpPath, "dump");
  const runner = fakeRunner(dockerScript());
  const first = fakeIo({ cwd: prepared.directory });
  assert.equal(await runArti(["deploy", "up", "--backup", "--yes"], { io: first, runner }), EXIT.ok);
  const second = fakeIo({ cwd: prepared.directory });
  assert.equal(await runArti(["backup", "--storage"], { io: second, runner }), EXIT.ok);
  const third = fakeIo({ cwd: prepared.directory });
  assert.equal(await runArti(["restore", dumpPath, "--yes"], { io: third, runner }), EXIT.ok);
  assert.equal(argvHasSecret(runner.calls), null);
});
