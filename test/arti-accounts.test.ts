import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import type { AccountsDeps, AccountsStore } from "../apps/api/src/cli/accounts/types.ts";
import { composeBaseArgs } from "../apps/api/src/cli/core/compose.ts";
import { EXIT } from "../apps/api/src/cli/core/exit-codes.ts";
import type { Io } from "../apps/api/src/cli/core/io.ts";
import type { RunOptions, Runner } from "../apps/api/src/cli/core/runner.ts";
import type { ComposeTarget } from "../apps/api/src/cli/core/target.ts";
import { runArti } from "../apps/api/src/cli/run.ts";
import { recordAdminEvent } from "../apps/api/src/logging/admin-events.ts";

const PUBLIC_ORIGIN = "https://artiflow.test";
const STRONG_SECRET = "0f9e8d7c6b5a4938271605f4e3d2c1b0a9f8e7d6c5b4a39281706f5e4d3c2b1a";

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
  const directory = mkdtempSync(join(tmpdir(), "arti-accounts-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop();
    if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
  }
});

type FakeStoreOptions = Partial<AccountsStore> & { accounts?: Record<string, string>; administrators?: string[] };

type FakeStore = AccountsStore & { calls: string[] };

function fakeStore(options: FakeStoreOptions = {}): FakeStore {
  const { accounts = {}, administrators = ["admin@example.test"], ...overrides } = options;
  const calls: string[] = [];
  const store: AccountsStore = {
    async grantAdministrator(email) {
      calls.push(`grant:${email}`);
      return "changed";
    },
    async revokeAdministrator(email) {
      calls.push(`revoke:${email}`);
      return "revoked";
    },
    async listAdministrators() {
      calls.push("list");
      return administrators;
    },
    async invite(email, publicOrigin) {
      calls.push(`invite:${email}:${publicOrigin}`);
      return { kind: "created", link: `${publicOrigin}/register#token=invite` };
    },
    async issueResetLink(email, publicOrigin) {
      calls.push(`reset:${email}:${publicOrigin}`);
      return { kind: "issued", link: `${publicOrigin}/reset-password#token=reset` };
    },
    async findAccount(email) {
      calls.push(`find:${email}`);
      const id = accounts[email];
      return id === undefined ? null : { id };
    },
    async deactivateAccount(userId) {
      calls.push(`deactivate:${userId}`);
      return "changed";
    },
    async reactivateAccount(userId) {
      calls.push(`reactivate:${userId}`);
      return "changed";
    },
    async purgeAccount(input) {
      calls.push(`purge:${input.userId}`);
      return "purged";
    },
    ...overrides,
  };
  return Object.assign(store, { calls });
}

function accountDeps(store: AccountsStore): AccountsDeps {
  return { store, publicOrigin: PUBLIC_ORIGIN };
}

type RunOptionsForAccounts = {
  store?: AccountsStore;
  env?: Record<string, string | undefined>;
  cwd?: string;
  answers?: string[];
};

async function runAccountCommand(args: string[], options: RunOptionsForAccounts = {}) {
  const io = fakeIo({
    cwd: options.cwd ?? temporaryDirectory(),
    ...(options.env === undefined ? {} : { env: options.env }),
  });
  if (options.answers !== undefined) io.answers.push(...options.answers);
  const runner = fakeRunner(() => ({ code: 0 }));
  const code = await runArti(args, {
    io,
    runner,
    ...(options.store === undefined ? {} : { accounts: accountDeps(options.store) }),
  });
  return { io, code, runner };
}

type EmailCommand = { name: string; path: string[] };

const EMAIL_COMMANDS: EmailCommand[] = [
  { name: "admin grant", path: ["admin", "grant"] },
  { name: "admin revoke", path: ["admin", "revoke"] },
  { name: "user invite", path: ["user", "invite"] },
  { name: "user reset-password", path: ["user", "reset-password"] },
  { name: "user deactivate", path: ["user", "deactivate"] },
  { name: "user activate", path: ["user", "activate"] },
];

test("every email command refuses a missing, extra, unknown or malformed argument with exit 2", async () => {
  for (const command of EMAIL_COMMANDS) {
    const cases: { args: string[]; message: RegExp }[] = [
      { args: command.path, message: /^usage: arti / },
      { args: [...command.path, "person@example.test", "second@example.test"], message: /^usage: arti / },
      { args: [...command.path, "person@example.test", "--force"], message: /^usage: arti / },
      { args: [...command.path, "not-an-address"], message: /not a valid email address/ },
    ];
    for (const testCase of cases) {
      const result = await runAccountCommand(testCase.args, { store: fakeStore() });
      assert.equal(result.code, EXIT.usage, `${command.name} with ${JSON.stringify(testCase.args)}`);
      assert.match(result.io.err[0] ?? "", testCase.message);
      assert.deepEqual(result.io.out, []);
    }
  }
});

test("admin list takes no argument", async () => {
  const extra = await runAccountCommand(["admin", "list", "extra"], { store: fakeStore() });
  assert.equal(extra.code, EXIT.usage);
  assert.match(extra.io.err[0] ?? "", /^usage: arti admin list$/);

  const unknown = await runAccountCommand(["admin", "list", "--force"], { store: fakeStore() });
  assert.equal(unknown.code, EXIT.usage);

  const listed = await runAccountCommand(["admin", "list"], {
    store: fakeStore({ administrators: ["alpha@example.test", "zeta@example.test"] }),
  });
  assert.equal(listed.code, EXIT.ok);
  assert.deepEqual(listed.io.out, ["alpha@example.test", "zeta@example.test"]);
  assert.deepEqual(listed.io.err, []);
});

test("purge refuses both, neither, an unknown flag, an extra argument and an invalid target with exit 2", async () => {
  const email = "person@example.test";
  const cases: { args: string[]; message: RegExp }[] = [
    { args: ["--delete-content", "--yes"], message: /^usage: arti user purge / },
    {
      args: [email, "second@example.test", "--delete-content", "--yes"],
      message: /^usage: arti user purge /,
    },
    { args: [email, "--delete-all", "--yes"], message: /^usage: arti user purge / },
    { args: ["not-an-address", "--delete-content", "--yes"], message: /not a valid email address/ },
    { args: [email, "--yes"], message: /choose exactly one content choice/ },
    { args: [email, "--reassign-to", email, "--delete-content", "--yes"], message: /cannot be combined/ },
    {
      args: [email, "--reassign-to", "not-an-address", "--yes"],
      message: /--reassign-to argument is not a valid email address/,
    },
  ];

  for (const testCase of cases) {
    const store = fakeStore();
    const result = await runAccountCommand(["user", "purge", ...testCase.args], { store });
    assert.equal(result.code, EXIT.usage, JSON.stringify(testCase.args));
    assert.match(result.io.err[0] ?? "", testCase.message);
    assert.deepEqual(result.io.out, []);
    assert.deepEqual(store.calls, []);
  }
});

test("a refusal by state exits 1 and names why", async () => {
  const grant = await runAccountCommand(["admin", "grant", "person@example.test"], {
    store: fakeStore({ grantAdministrator: async () => "missing" }),
  });
  assert.equal(grant.code, EXIT.refused);
  assert.equal(
    grant.io.err[0],
    "arti admin grant: no account exists for that address; invite it with arti user invite first.",
  );

  const revoke = await runAccountCommand(["admin", "revoke", "person@example.test"], {
    store: fakeStore({ revokeAdministrator: async () => "not-administrator" }),
  });
  assert.equal(revoke.code, EXIT.refused);
  assert.equal(revoke.io.err[0], "arti admin revoke: that account is not an administrator; nothing to revoke.");

  const deactivate = await runAccountCommand(["user", "deactivate", "person@example.test"], {
    store: fakeStore({ findAccount: async () => ({ id: "user-1" }), deactivateAccount: async () => "unchanged" }),
  });
  assert.equal(deactivate.code, EXIT.refused);
  assert.equal(deactivate.io.err[0], "arti user deactivate: that account is already deactivated; nothing changed.");

  const activate = await runAccountCommand(["user", "activate", "person@example.test"], {
    store: fakeStore({ findAccount: async () => ({ id: "user-1" }), reactivateAccount: async () => "unchanged" }),
  });
  assert.equal(activate.code, EXIT.refused);
  assert.equal(activate.io.err[0], "arti user activate: that account is already active; nothing changed.");

  const purge = await runAccountCommand(["user", "purge", "person@example.test", "--delete-content"], {
    store: fakeStore(),
  });
  assert.equal(purge.code, EXIT.refused);
  assert.equal(purge.io.err[0], "arti user purge: no account exists for that address.");
  assert.equal(
    purge.io.err.some((line) => line.includes("to confirm")),
    false,
    "an unknown account is refused before the prompt",
  );
});

test("configuration is exit 3 and an unreachable database is exit 4", async () => {
  const missing = await runAccountCommand(["admin", "list"], { env: {} });
  assert.equal(missing.code, EXIT.config);
  assert.match(missing.io.err[0] ?? "", /^arti admin list: configuration is invalid: /);

  const unreachableDatabase = {
    DATABASE_URL: "postgres://artiflow_unit:local_only@127.0.0.1:1/artiflow",
    ARTIFLOW_STORAGE_LOCAL_ROOT: "/tmp/artiflow-arti-accounts-unit",
    ARTIFLOW_AUTH_SECRET: STRONG_SECRET,
  };
  const unavailable = await runAccountCommand(["admin", "list"], { env: unreachableDatabase });
  assert.equal(unavailable.code, EXIT.unavailable);
  assert.equal(
    unavailable.io.err[0],
    "arti admin list: the database is unavailable; check DATABASE_URL and that migrations are applied.",
  );
});

test("purge confirms with the address and changes nothing without it", async () => {
  const email = "person@example.test";
  const accounts = { [email]: "user-1" };

  const unansweredStore = fakeStore({ accounts });
  const unanswered = await runAccountCommand(["user", "purge", email, "--delete-content"], {
    store: unansweredStore,
  });
  assert.equal(unanswered.code, EXIT.notConfirmed);
  assert.equal(unanswered.io.err[0], `arti user purge: type ${email} to confirm the purge of ${email}:`);
  assert.deepEqual(
    unansweredStore.calls.filter((call) => call.startsWith("purge:")),
    [],
  );

  const wrongStore = fakeStore({ accounts });
  const wrong = await runAccountCommand(["user", "purge", email, "--delete-content"], {
    store: wrongStore,
    answers: ["someone-else@example.test"],
  });
  assert.equal(wrong.code, EXIT.notConfirmed);
  assert.deepEqual(
    wrongStore.calls.filter((call) => call.startsWith("purge:")),
    [],
  );

  const emptyStore = fakeStore({ accounts });
  const empty = await runAccountCommand(["user", "purge", email, "--delete-content"], {
    store: emptyStore,
    answers: [""],
  });
  assert.equal(empty.code, EXIT.notConfirmed);
  assert.deepEqual(
    emptyStore.calls.filter((call) => call.startsWith("purge:")),
    [],
  );

  const confirmedStore = fakeStore({ accounts });
  const confirmed = await runAccountCommand(["user", "purge", email, "--delete-content"], {
    store: confirmedStore,
    answers: [email],
  });
  assert.equal(confirmed.code, EXIT.ok);
  assert.deepEqual(confirmedStore.calls, [`find:${email}`, "purge:user-1"]);

  const yesStore = fakeStore({ accounts });
  const yes = await runAccountCommand(["user", "purge", email, "--delete-content", "--yes"], { store: yesStore });
  assert.equal(yes.code, EXIT.ok);
  assert.equal(
    yes.io.err.some((line) => line.includes("to confirm")),
    false,
    "--yes skips the prompt",
  );
  assert.deepEqual(yesStore.calls, [`find:${email}`, "purge:user-1"]);
});

test("purge accepts the confirmation in any letter case and with surrounding spaces", async () => {
  const email = "person@example.test";

  const mixedCaseStore = fakeStore({ accounts: { [email]: "user-1" } });
  const mixedCase = await runAccountCommand(["user", "purge", email, "--delete-content"], {
    store: mixedCaseStore,
    answers: ["  Person@Example.Test  "],
  });
  assert.equal(mixedCase.code, EXIT.ok);
  assert.deepEqual(mixedCaseStore.calls, [`find:${email}`, "purge:user-1"]);

  const otherStore = fakeStore({ accounts: { [email]: "user-1" } });
  const other = await runAccountCommand(["user", "purge", email, "--delete-content"], {
    store: otherStore,
    answers: ["  Other@Example.Test  "],
  });
  assert.equal(other.code, EXIT.notConfirmed);
  assert.deepEqual(
    otherStore.calls.filter((call) => call.startsWith("purge:")),
    [],
  );
});

test("purge checks the account and the reassignment target before the prompt", async () => {
  const email = "person@example.test";

  const missingTargetStore = fakeStore({ accounts: { [email]: "user-1" } });
  const missingTarget = await runAccountCommand(["user", "purge", email, "--reassign-to", "missing@example.test"], {
    store: missingTargetStore,
  });
  assert.equal(missingTarget.code, EXIT.refused);
  assert.equal(
    missingTarget.io.err[0],
    "arti user purge: no account exists for the reassignment target; nothing was purged.",
  );
  assert.equal(
    missingTarget.io.err.some((line) => line.includes("to confirm")),
    false,
    "a missing target is refused before the prompt",
  );

  const sameAccountStore = fakeStore({ accounts: { [email]: "user-1" } });
  const sameAccount = await runAccountCommand(["user", "purge", email, "--reassign-to", email], {
    store: sameAccountStore,
  });
  assert.equal(sameAccount.code, EXIT.refused);
  assert.equal(
    sameAccount.io.err[0],
    "arti user purge: the reassignment target is the same account; nothing was purged.",
  );
  assert.equal(
    sameAccount.io.err.some((line) => line.includes("to confirm")),
    false,
    "the same account is refused before the prompt",
  );
  assert.deepEqual(
    sameAccountStore.calls.filter((call) => call.startsWith("purge:")),
    [],
  );
});

test("json mode writes one envelope for a success, a refusal and the link commands", async () => {
  const granted = await runAccountCommand(["admin", "grant", "person@example.test", "--json"], { store: fakeStore() });
  assert.equal(granted.code, EXIT.ok);
  assert.deepEqual(JSON.parse(granted.io.out[0] ?? ""), {
    ok: true,
    command: "admin grant",
    result: { email: "person@example.test", changed: true },
  });
  assert.equal(granted.io.out.length, 1);
  assert.deepEqual(granted.io.err, []);

  const refused = await runAccountCommand(["admin", "grant", "person@example.test", "--json"], {
    store: fakeStore({ grantAdministrator: async () => "missing" }),
  });
  assert.equal(refused.code, EXIT.refused);
  assert.deepEqual(JSON.parse(refused.io.out[0] ?? ""), {
    ok: false,
    command: "admin grant",
    exitCode: 1,
    error: {
      code: "account_not_found",
      message: "arti admin grant: no account exists for that address; invite it with arti user invite first.",
    },
  });
  assert.deepEqual(refused.io.err, []);

  const invited = await runAccountCommand(["user", "invite", "person@example.test", "--json"], {
    store: fakeStore(),
  });
  assert.deepEqual(JSON.parse(invited.io.out[0] ?? ""), {
    ok: true,
    command: "user invite",
    result: { email: "person@example.test", link: `${PUBLIC_ORIGIN}/register#token=invite` },
  });

  const reset = await runAccountCommand(["user", "reset-password", "person@example.test", "--json"], {
    store: fakeStore(),
  });
  assert.deepEqual(JSON.parse(reset.io.out[0] ?? ""), {
    ok: true,
    command: "user reset-password",
    result: { email: "person@example.test", link: `${PUBLIC_ORIGIN}/reset-password#token=reset` },
  });

  const listed = await runAccountCommand(["admin", "list", "--json"], {
    store: fakeStore({ administrators: ["alpha@example.test"] }),
  });
  assert.deepEqual(JSON.parse(listed.io.out[0] ?? ""), {
    ok: true,
    command: "admin list",
    result: { administrators: ["alpha@example.test"] },
  });

  const purged = await runAccountCommand(
    ["user", "purge", "person@example.test", "--delete-content", "--yes", "--json"],
    { store: fakeStore({ accounts: { "person@example.test": "user-1" } }) },
  );
  assert.deepEqual(JSON.parse(purged.io.out[0] ?? ""), {
    ok: true,
    command: "user purge",
    result: { email: "person@example.test", purged: true },
  });
});

type Captured<T> = { lines: string[]; value: T };

async function captureStderr<T>(fn: () => Promise<T>): Promise<Captured<T>> {
  const lines: string[] = [];
  const target = process.stderr as unknown as { write(chunk: string | Uint8Array): boolean };
  const original = target.write;
  target.write = (chunk: string | Uint8Array): boolean => {
    lines.push(String(chunk).trimEnd());
    return true;
  };
  try {
    return { lines, value: await fn() };
  } finally {
    target.write = original;
  }
}

test("a json run keeps the audit line on stderr and stdout parseable", async () => {
  const store = fakeStore({
    grantAdministrator: async () => {
      recordAdminEvent({
        event: "role.granted",
        actorId: "console",
        actorRole: "console",
        subjectId: "user-1",
        outcome: "applied",
      });
      return "changed";
    },
  });
  const captured = await captureStderr(() =>
    runAccountCommand(["admin", "grant", "person@example.test", "--json"], { store }),
  );
  assert.equal(captured.value.code, EXIT.ok);
  assert.equal(captured.value.io.out.length, 1);
  assert.deepEqual(JSON.parse(captured.value.io.out[0] ?? ""), {
    ok: true,
    command: "admin grant",
    result: { email: "person@example.test", changed: true },
  });
  assert.equal(captured.lines.length, 1);
  assert.equal(JSON.parse(captured.lines[0] ?? "").event, "role.granted");
});

type Stack = { directory: string; target: ComposeTarget };

function stack(): Stack {
  const directory = temporaryDirectory();
  const envFile = join(directory, "stack.env");
  const composeFile = join(directory, "compose.yml");
  writeFileSync(envFile, "ARTIFLOW_VERSION=0.9.0\n");
  writeFileSync(composeFile, "name: artiflow\nservices: {}\n");
  writeFileSync(
    join(directory, "arti.json"),
    JSON.stringify({
      envFile,
      composeFiles: [composeFile],
      projectDirectory: directory,
      checkout: false,
    }),
  );
  const target: ComposeTarget = {
    kind: "compose",
    envFile,
    composeFiles: [composeFile],
    projectDirectory: directory,
    checkout: false,
    env: { ARTIFLOW_VERSION: "0.9.0" },
    cwd: directory,
  };
  return { directory, target };
}

test("a compose target forwards the account command with the exact argv", async () => {
  const prepared = stack();
  const io = fakeIo({ cwd: prepared.directory });
  const runner = fakeRunner((call) =>
    call.args.includes("ps") ? { code: 0, stdout: "api-container-id\n" } : { code: 0 },
  );
  const code = await runArti(["admin", "grant", "person@example.test", "--target", "compose", "--json"], {
    io,
    runner,
  });
  assert.equal(code, EXIT.ok);
  assert.deepEqual(runner.calls[0]?.args, [...composeBaseArgs(prepared.target), "ps", "-q", "api"]);
  assert.deepEqual(runner.calls[1]?.args, [
    ...composeBaseArgs(prepared.target),
    "exec",
    "-T",
    "api",
    "arti",
    "--target",
    "direct",
    "admin",
    "grant",
    "person@example.test",
    "--json",
  ]);
});
