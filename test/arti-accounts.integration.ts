import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import { eq } from "drizzle-orm";

import { user } from "../apps/api/src/adapters/postgres/db/schema.ts";
import { loadConfig } from "../apps/api/src/config.ts";
import { DEACTIVATED_ACCOUNT_STATUS } from "../apps/api/src/identity/account-status.ts";
import { ADMINISTRATOR_ROLE } from "../apps/api/src/identity/roles.ts";
import { startAdminHarness, type AdminHarness, type CommandResult } from "./helpers/admin-harness.ts";
import { seedTrustedAccount, type TrustedAccount } from "./helpers/trusted-accounts.ts";

const TEST_TIMEOUT_MS = 30_000;
const integration = (name: string, fn: () => Promise<void>) => test(name, { timeout: TEST_TIMEOUT_MS }, fn);

const REGISTER_PREFIX = "/register#token=";
const RESET_PREFIX = "/reset-password#token=";
const EXIT_NOT_CONFIRMED = 5;

let harness: AdminHarness | null = null;

function target(): AdminHarness {
  assert.ok(harness, "the harness started");
  return harness;
}

function arti(args: string[], stdin?: string): CommandResult {
  return target().command("apps/api/src/cli/main.ts", ["--target", "direct", ...args], stdin);
}

function legacy(script: string, args: string[], stdin?: string): CommandResult {
  return target().command(script, args, stdin);
}

function linesOf(output: string): string[] {
  return output.split("\n").filter((line) => line !== "");
}

function singleLine(output: string): string {
  const lines = linesOf(output);
  assert.equal(lines.length, 1, `exactly one line: ${output}`);
  return lines[0] ?? "";
}

function auditOf(output: string): Record<string, unknown> {
  const parsed = JSON.parse(singleLine(output)) as Record<string, unknown>;
  assert.equal(parsed.level, "info", "the audit record names its level");
  return parsed;
}

function assertRefusal(result: CommandResult): void {
  assert.equal(result.stdout, "", "a refusal writes nothing to stdout");
  assert.equal(result.stderr.trim().length > 0, true, "a refusal explains itself on stderr");
  assert.equal(/^\s+at\s/m.test(result.stderr), false, "no stack trace");
}

function linkOnStdout(result: CommandResult, prefix: string): void {
  assert.equal(result.status, 0, `the command succeeds: ${result.stderr}`);
  const link = singleLine(result.stdout);
  assert.equal(link.startsWith(prefix), true, `the link uses the configured origin: ${link}`);
}

async function storedAccount(email: string): Promise<{ id: string; role: string; status: string } | null> {
  const rows = await target()
    .database.db.select({ id: user.id, role: user.role, status: user.status })
    .from(user)
    .where(eq(user.email, email))
    .limit(1);
  return rows[0] ?? null;
}

async function member(name: string, role?: "member" | "administrator"): Promise<TrustedAccount> {
  return await seedTrustedAccount(target().database, { name, ...(role === undefined ? {} : { role }) });
}

before(async () => {
  harness = await startAdminHarness(loadConfig(process.env));
});

after(async () => {
  await harness?.close();
  harness = null;
});

integration("admin grant promotes a member through both entry points and records the same event", async () => {
  const artiMember = await member("Arti Grant Member");
  const legacyMember = await member("Legacy Grant Member");

  const artiResult = arti(["admin", "grant", artiMember.email]);
  assert.equal(artiResult.status, 0, `arti grant succeeds: ${artiResult.stderr}`);
  assert.equal(artiResult.stderr, "");
  const artiEvent = auditOf(artiResult.stdout);
  assert.equal(artiEvent.event, "role.granted");
  assert.equal(artiEvent.actorId, "console");
  assert.equal(artiEvent.actorRole, "console");
  assert.equal(artiEvent.outcome, "applied");
  assert.equal(artiEvent.subjectId, artiMember.userId);

  const legacyResult = legacy("admin:grant", [legacyMember.email]);
  assert.equal(legacyResult.status, 0, `legacy grant succeeds: ${legacyResult.stderr}`);
  assert.equal(legacyResult.stderr, "");
  const legacyEvent = auditOf(legacyResult.stdout);
  assert.equal(legacyEvent.event, "role.granted");
  assert.equal(legacyEvent.actorId, "console");
  assert.equal(legacyEvent.actorRole, "console");
  assert.equal(legacyEvent.outcome, "applied");
  assert.equal(legacyEvent.subjectId, legacyMember.userId);

  assert.equal((await storedAccount(artiMember.email))?.role, ADMINISTRATOR_ROLE);
  assert.equal((await storedAccount(legacyMember.email))?.role, ADMINISTRATOR_ROLE);
});

integration(
  "admin grant refuses an unknown address in both entry points and names the invitation command",
  async () => {
    const unknown = `unknown-grant-${randomUUID()}@example.test`;

    const artiResult = arti(["admin", "grant", unknown]);
    assertRefusal(artiResult);
    assert.equal(artiResult.status, 1, "a state refusal exits 1");
    assert.equal(artiResult.stderr.includes("arti user invite"), true, artiResult.stderr);

    const legacyResult = legacy("admin:grant", [unknown]);
    assertRefusal(legacyResult);
    assert.equal(legacyResult.status, 1, "the legacy command keeps exit 1");
    assert.equal(legacyResult.stderr.includes("user:invite"), true, legacyResult.stderr);
    assert.equal(legacyResult.stderr.includes("arti user invite"), false, legacyResult.stderr);

    assert.equal(await storedAccount(unknown), null, "an unknown address creates no account");
  },
);

integration("admin revoke demotes an administrator and refuses a member through both entry points", async () => {
  const artiAdministrator = await member("Arti Revoke Administrator", ADMINISTRATOR_ROLE);
  const legacyAdministrator = await member("Legacy Revoke Administrator", ADMINISTRATOR_ROLE);
  const notAdministrator = await member("Arti Revoke Member");

  const artiResult = arti(["admin", "revoke", artiAdministrator.email]);
  assert.equal(artiResult.status, 0, `arti revoke succeeds: ${artiResult.stderr}`);
  const artiEvent = auditOf(artiResult.stdout);
  assert.equal(artiEvent.event, "role.revoked");
  assert.equal(artiEvent.subjectId, artiAdministrator.userId);

  const legacyResult = legacy("admin:revoke", [legacyAdministrator.email]);
  assert.equal(legacyResult.status, 0, `legacy revoke succeeds: ${legacyResult.stderr}`);
  const legacyEvent = auditOf(legacyResult.stdout);
  assert.equal(legacyEvent.event, "role.revoked");
  assert.equal(legacyEvent.subjectId, legacyAdministrator.userId);

  const artiRefusal = arti(["admin", "revoke", notAdministrator.email]);
  assertRefusal(artiRefusal);
  assert.equal(artiRefusal.status, 1);
  assert.equal(artiRefusal.stderr.includes("not an administrator"), true, artiRefusal.stderr);

  const legacyRefusal = legacy("admin:revoke", [notAdministrator.email]);
  assertRefusal(legacyRefusal);
  assert.equal(legacyRefusal.status, 1);
  assert.equal(legacyRefusal.stderr.includes("not an administrator"), true, legacyRefusal.stderr);

  assert.equal((await storedAccount(artiAdministrator.email))?.role, "member");
  assert.equal((await storedAccount(legacyAdministrator.email))?.role, "member");
});

integration("admin list prints the same administrators through both entry points", async () => {
  const administrator = await member("Listed Administrator", ADMINISTRATOR_ROLE);

  const artiResult = arti(["admin", "list"]);
  assert.equal(artiResult.status, 0, `arti list succeeds: ${artiResult.stderr}`);
  assert.equal(artiResult.stderr, "");
  const artiEmails = linesOf(artiResult.stdout);
  assert.equal(artiEmails.includes(administrator.email), true);
  assert.deepEqual(artiEmails.slice().sort(), artiEmails, "the list is sorted");

  const legacyResult = legacy("admin:list", []);
  assert.equal(legacyResult.status, 0, `legacy list succeeds: ${legacyResult.stderr}`);
  assert.equal(legacyResult.stderr, "");
  assert.deepEqual(linesOf(legacyResult.stdout), artiEmails, "both entry points print the same list");

  const jsonResult = arti(["admin", "list", "--json"]);
  assert.equal(jsonResult.status, 0, `arti list --json succeeds: ${jsonResult.stderr}`);
  const envelope = JSON.parse(singleLine(jsonResult.stdout)) as {
    ok: boolean;
    result: { administrators: string[] };
  };
  assert.equal(envelope.ok, true);
  assert.deepEqual(envelope.result.administrators, artiEmails);
});

integration(
  "user invite and reset-password print a link on stdout and the audit on stderr through both entry points",
  async () => {
    const artiInvite = `arti-invite-${randomUUID()}@example.test`;
    const legacyInvite = `legacy-invite-${randomUUID()}@example.test`;
    const origin = target().config.publicOrigin;

    const artiInvited = arti(["user", "invite", artiInvite]);
    linkOnStdout(artiInvited, `${origin}${REGISTER_PREFIX}`);
    assert.equal(auditOf(artiInvited.stderr).event, "invitation.created");
    assert.equal(artiInvited.stderr.includes(artiInvite), false, "the audit carries no address");

    const legacyInvited = legacy("user:invite", [legacyInvite]);
    linkOnStdout(legacyInvited, `${origin}${REGISTER_PREFIX}`);
    assert.equal(auditOf(legacyInvited.stderr).event, "invitation.created");
    assert.equal(legacyInvited.stderr.includes(legacyInvite), false, "the audit carries no address");

    const resetOwner = await member("Reset Owner");
    const artiReset = arti(["user", "reset-password", resetOwner.email]);
    linkOnStdout(artiReset, `${origin}${RESET_PREFIX}`);
    assert.equal(auditOf(artiReset.stderr).event, "password.reset.issued");

    const legacyReset = legacy("user:reset-password", [resetOwner.email]);
    linkOnStdout(legacyReset, `${origin}${RESET_PREFIX}`);
    assert.equal(auditOf(legacyReset.stderr).event, "password.reset.issued");

    const unknown = `missing-reset-${randomUUID()}@example.test`;
    const artiRefusal = arti(["user", "reset-password", unknown]);
    assertRefusal(artiRefusal);
    assert.equal(artiRefusal.status, 1);
    assert.equal(artiRefusal.stderr.includes("no account exists for that address"), true);

    const legacyRefusal = legacy("user:reset-password", [unknown]);
    assertRefusal(legacyRefusal);
    assert.equal(legacyRefusal.status, 1);
    assert.equal(legacyRefusal.stderr.includes("no account exists for that address"), true);
  },
);

integration(
  "user deactivate and activate follow the same transitions and audit lines through both entry points",
  async () => {
    const artiMember = await member("Arti Lifecycle Member");
    const legacyMember = await member("Legacy Lifecycle Member");

    const artiDeactivated = arti(["user", "deactivate", artiMember.email]);
    assert.equal(artiDeactivated.status, 0, `arti deactivate succeeds: ${artiDeactivated.stderr}`);
    assert.equal(auditOf(artiDeactivated.stdout).event, "user.deactivated");
    assert.equal((await storedAccount(artiMember.email))?.status, DEACTIVATED_ACCOUNT_STATUS);

    const legacyDeactivated = legacy("user:deactivate", [legacyMember.email]);
    assert.equal(legacyDeactivated.status, 0, `legacy deactivate succeeds: ${legacyDeactivated.stderr}`);
    assert.equal(auditOf(legacyDeactivated.stdout).event, "user.deactivated");
    assert.equal((await storedAccount(legacyMember.email))?.status, DEACTIVATED_ACCOUNT_STATUS);

    const artiActivated = arti(["user", "activate", artiMember.email]);
    assert.equal(artiActivated.status, 0, `arti activate succeeds: ${artiActivated.stderr}`);
    assert.equal(auditOf(artiActivated.stdout).event, "user.reactivated");
    assert.equal((await storedAccount(artiMember.email))?.status, "active");

    const legacyActivated = legacy("user:activate", [legacyMember.email]);
    assert.equal(legacyActivated.status, 0, `legacy activate succeeds: ${legacyActivated.stderr}`);
    assert.equal(auditOf(legacyActivated.stdout).event, "user.reactivated");
    assert.equal((await storedAccount(legacyMember.email))?.status, "active");

    const artiRedundant = arti(["user", "activate", artiMember.email]);
    assertRefusal(artiRedundant);
    assert.equal(artiRedundant.status, 1);
    assert.equal(artiRedundant.stderr.includes("already active"), true);

    const legacyRedundant = legacy("user:activate", [legacyMember.email]);
    assertRefusal(legacyRedundant);
    assert.equal(legacyRedundant.status, 1);
    assert.equal(legacyRedundant.stderr.includes("already active"), true);

    const unknown = `unknown-lifecycle-${randomUUID()}@example.test`;
    const artiMissing = arti(["user", "deactivate", unknown]);
    assertRefusal(artiMissing);
    assert.equal(artiMissing.status, 1);
    const legacyMissing = legacy("user:deactivate", [unknown]);
    assertRefusal(legacyMissing);
    assert.equal(legacyMissing.status, 1);
  },
);

integration("user purge confirms by typing the address and purges through both entry points", async () => {
  const artiVictim = await member("Arti Purge Victim");
  const legacyVictim = await member("Legacy Purge Victim");

  const unconfirmed = arti(["user", "purge", artiVictim.email, "--delete-content"]);
  assertRefusal(unconfirmed);
  assert.equal(unconfirmed.status, EXIT_NOT_CONFIRMED, "an unanswered purge exits 5");
  assert.equal(unconfirmed.stderr.includes("not confirmed"), true, unconfirmed.stderr);
  assert.notEqual(await storedAccount(artiVictim.email), null, "an unconfirmed purge keeps the account");

  const artiPurged = arti(["user", "purge", artiVictim.email, "--delete-content"], `${artiVictim.email}\n`);
  assert.equal(artiPurged.status, 0, `the typed confirmation purges: ${artiPurged.stderr}`);
  assert.equal(auditOf(artiPurged.stdout).event, "user.purged");
  assert.equal(await storedAccount(artiVictim.email), null);

  const legacyPurged = legacy("user:purge", [legacyVictim.email, "--delete-content", "--yes"]);
  assert.equal(legacyPurged.status, 0, `the legacy purge succeeds: ${legacyPurged.stderr}`);
  const legacyEvent = auditOf(legacyPurged.stdout);
  assert.equal(legacyEvent.event, "user.purged");
  assert.equal(legacyEvent.subjectId, legacyVictim.userId);
  assert.equal(await storedAccount(legacyVictim.email), null);
});

integration("user purge refuses an unknown account, both choices and no choice in both entry points", async () => {
  const unknown = `unknown-purge-${randomUUID()}@example.test`;

  const artiMissing = arti(["user", "purge", unknown, "--delete-content", "--yes"]);
  assertRefusal(artiMissing);
  assert.equal(artiMissing.status, 1);
  assert.equal(artiMissing.stderr.includes("no account exists for that address"), true);

  const legacyMissing = legacy("user:purge", [unknown, "--delete-content", "--yes"]);
  assertRefusal(legacyMissing);
  assert.equal(legacyMissing.status, 1);
  assert.equal(legacyMissing.stderr.includes("no account exists for that address"), true);

  const victim = await member("Purge Choice Victim");
  const artiNeither = arti(["user", "purge", victim.email, "--yes"]);
  assertRefusal(artiNeither);
  assert.equal(artiNeither.status, 2, "a usage error exits 2");
  assert.equal(artiNeither.stderr.includes("choose exactly one content choice"), true);

  const legacyNeither = legacy("user:purge", [victim.email, "--yes"]);
  assertRefusal(legacyNeither);
  assert.equal(legacyNeither.status, 1, "the legacy command maps usage to 1");
  assert.equal(legacyNeither.stderr.includes("choose exactly one content choice"), true);

  const artiBoth = arti(["user", "purge", victim.email, "--reassign-to", victim.email, "--delete-content", "--yes"]);
  assertRefusal(artiBoth);
  assert.equal(artiBoth.status, 2);
  assert.equal(artiBoth.stderr.includes("cannot be combined"), true);

  const legacyBoth = legacy("user:purge", [victim.email, "--reassign-to", victim.email, "--delete-content", "--yes"]);
  assertRefusal(legacyBoth);
  assert.equal(legacyBoth.status, 1);
  assert.equal(legacyBoth.stderr.includes("cannot be combined"), true);

  assert.notEqual(await storedAccount(victim.email), null, "every refusal keeps the account");
});

integration("a json run keeps the audit line on stderr and stdout carries one envelope", async () => {
  const deactivated = await member("Json Deactivation Member");

  const result = arti(["user", "deactivate", deactivated.email, "--json"]);
  assert.equal(result.status, 0, `the json command succeeds: ${result.stderr}`);
  const envelope = JSON.parse(singleLine(result.stdout)) as {
    ok: boolean;
    command: string;
    result: { email: string; changed: boolean };
  };
  assert.deepEqual(envelope, {
    ok: true,
    command: "user deactivate",
    result: { email: deactivated.email, changed: true },
  });
  assert.equal(linesOf(result.stderr).length, 1);
  assert.equal(auditOf(result.stderr).event, "user.deactivated");
});
