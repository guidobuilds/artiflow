import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { after, afterEach, before, test } from "node:test";

import { eq } from "drizzle-orm";

import type { EmailConfiguration } from "@artiflow/contracts/admin";
import type { EmailDelivery } from "@artiflow/contracts/email";

import { registrationInvite } from "../apps/api/src/adapters/postgres/db/invite-schema.ts";
import { passwordResetToken } from "../apps/api/src/adapters/postgres/db/password-reset-schema.ts";
import { user } from "../apps/api/src/adapters/postgres/db/schema.ts";
import { instanceSecret, instanceSetting } from "../apps/api/src/adapters/postgres/db/settings-schema.ts";
import { withAccounts } from "../apps/api/src/cli/accounts/database.ts";
import { executeInvite } from "../apps/api/src/cli/accounts/invite.ts";
import { executeResetPassword } from "../apps/api/src/cli/accounts/reset-password.ts";
import { legacyWording } from "../apps/api/src/cli/accounts/wording.ts";
import type { Outcome } from "../apps/api/src/cli/core/outcome.ts";
import { loadConfig } from "../apps/api/src/config.ts";
import { decodeSecretKey } from "../apps/api/src/settings/secrets.ts";
import {
  adminGet,
  adminPost,
  adminPut,
  assertStatus,
  publicPost,
  startAdminHarness,
  type AdminHarness,
} from "./helpers/admin-harness.ts";
import { assertNoSensitiveContent, captureAudit, eventsNamed, singleEventNamed } from "./helpers/audit.ts";
import { emailRecorder, linkIn } from "./helpers/email-fakes.ts";
import { seedTrustedAccount, trustedSession, type TrustedSession } from "./helpers/trusted-accounts.ts";

const TEST_TIMEOUT_MS = 40_000;
const integration = (name: string, fn: () => Promise<void>) => test(name, { timeout: TEST_TIMEOUT_MS }, fn);

const EMAIL_PATH = "/api/admin/email";
const INVITATIONS_PATH = "/api/admin/invitations";
const RESET_LINKS_PATH = "/api/admin/reset-links";
const ENCODED_KEY = randomBytes(32).toString("base64");
const TENANT_ID = randomUUID();
const CLIENT_ID = randomUUID();
const GRAPH_SECRET = `graph-secret-${randomUUID()}`;
const SMTP_PASSWORD = ` smtp-secret-${randomUUID()} `;
const TEST_RECIPIENT = "it@acme.example";
const PRIVATE_KEY = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
}).privateKey;
const SERVICE_ACCOUNT = {
  type: "service_account",
  client_email: "mailer@project.iam.gserviceaccount.com",
  client_id: "117000000000000000000",
  private_key_id: "key-1",
  private_key: PRIVATE_KEY,
};

type LinkAnswer = { link: string; delivery: EmailDelivery };
type InvitationAnswer = LinkAnswer & { invitation: { id: string; email: string } };
type Draft = Record<string, unknown>;

const email = emailRecorder();
let harness: AdminHarness | null = null;
let keyless: AdminHarness | null = null;
let administrator: TrustedSession | null = null;
let member: TrustedSession | null = null;

function target(): AdminHarness {
  assert.ok(harness, "the harness started");
  return harness;
}

function cookie(): string {
  assert.ok(administrator, "the administrator exists");
  return administrator.cookie;
}

function fixture() {
  return { database: target().database, baseUrl: target().baseUrl, origin: target().config.publicOrigin };
}

const microsoft = (overrides: Draft = {}) => ({
  microsoft: { tenantId: TENANT_ID, clientId: CLIENT_ID, sender: "artiflow@acme.example", ...overrides },
});
const google = (overrides: Draft = {}) => ({ google: { sender: "artiflow@acme.example", ...overrides } });
const smtp = (overrides: Draft = {}) => ({
  smtp: {
    host: "smtp.acme.example",
    port: 587,
    tls: "starttls",
    username: "relay",
    sender: "artiflow@acme.example",
    ...overrides,
  },
});

function draft(transport: string | null, transports: Draft, overrides: Draft = {}): Draft {
  return {
    revision: null,
    enabled: true,
    transport,
    displayName: "Acme Artiflow",
    replyTo: "",
    subjectPrefix: "",
    transports,
    testRecipient: TEST_RECIPIENT,
    ...overrides,
  };
}

async function view(): Promise<EmailConfiguration> {
  const response = await adminGet(target(), EMAIL_PATH, cookie());
  assertStatus(response, 200, "the configuration is readable");
  return (await response.json()) as EmailConfiguration;
}

function put(body: unknown): Promise<Response> {
  return adminPut(target(), EMAIL_PATH, body, cookie());
}

async function save(body: Draft): Promise<EmailConfiguration> {
  const { revision } = await view();
  const response = await put({ ...body, revision });
  assert.equal(response.status, 200, await response.clone().text());
  return (await response.json()) as EmailConfiguration;
}

async function refused(body: Draft, status: number, error: string): Promise<void> {
  const { revision } = await view();
  const response = await put({ ...body, revision });
  assert.deepEqual({ status: response.status, body: await response.json() }, { status, body: { error } });
}

async function storedSecrets(): Promise<string[]> {
  const rows = await target().database.db.select({ name: instanceSecret.name }).from(instanceSecret);
  return rows.map((row) => row.name).sort();
}

async function invite(address = `invited-${randomUUID()}@example.test`): Promise<InvitationAnswer> {
  const response = await adminPost(target(), INVITATIONS_PATH, { email: address }, cookie());
  assertStatus(response, 200, "the invitation is issued");
  return (await response.json()) as InvitationAnswer;
}

function tokenOf(link: string): string {
  return link.split("#token=")[1] ?? "";
}

async function previews(link: string): Promise<boolean> {
  return (await publicPost(target(), "/api/auth/registration/preview", { token: tokenOf(link) })).status === 200;
}

before(async () => {
  const config = loadConfig(process.env);
  harness = await startAdminHarness(
    { ...config, secretEncryptionKey: decodeSecretKey(ENCODED_KEY) },
    { createEmailTransport: email.createTransport },
  );
  administrator = await trustedSession(fixture(), { role: "administrator", name: "Email Administrator" });
  member = await trustedSession(fixture(), { name: "Email Member" });
});

after(async () => {
  await keyless?.close();
  await harness?.close();
});

afterEach(async () => {
  email.reset();
  await target().database.db.delete(instanceSetting).where(eq(instanceSetting.key, "email.delivery"));
  await target().database.db.delete(instanceSecret);
});

integration("only an administrator reads or changes the configuration", async () => {
  const cookies = member?.cookie ?? "";
  assertStatus(await adminGet(target(), EMAIL_PATH, cookies), 403, "a member cannot read it");
  assertStatus(await adminPut(target(), EMAIL_PATH, draft("smtp", smtp()), cookies), 403, "a member cannot change it");
  assertStatus(await adminGet(target(), EMAIL_PATH, ""), 401, "a visitor cannot read it");
  assert.equal(email.sent.length, 0);
});

integration("an unconfigured instance reports no transport and sends nothing", async () => {
  const configuration = await view();
  assert.equal(configuration.revision, null);
  assert.equal(configuration.enabled, false);
  assert.equal(configuration.transport, null);
  assert.equal(configuration.verifiedAt, null);
  assert.deepEqual(configuration.readiness, { encryptionKey: true, storedSecretReadable: true });

  const { result, lines } = await captureAudit(() => invite());
  assert.deepEqual(result.delivery, { status: "skipped" });
  assert.equal(await previews(result.link), true);
  assert.equal(email.sent.length, 0);
  assert.equal(lines.filter((line) => String(line.event).startsWith("email.")).length, 0);
  for (const path of [INVITATIONS_PATH, "/api/admin/users"]) {
    const body = (await (await adminGet(target(), path, cookie())).json()) as { emailEnabled: boolean };
    assert.equal(body.emailEnabled, false, path);
  }
});

integration("without an encryption key nothing can be configured, but delivery can be turned off", async () => {
  const config = loadConfig(process.env);
  keyless ??= await startAdminHarness(
    { ...config, secretEncryptionKey: null },
    { createEmailTransport: email.createTransport },
  );
  const at = keyless;
  const admin = await trustedSession(
    { database: at.database, baseUrl: at.baseUrl, origin: at.config.publicOrigin },
    { role: "administrator" },
  );
  const answer = await adminPut(at, EMAIL_PATH, draft("smtp", smtp({ password: SMTP_PASSWORD })), admin.cookie);
  assertStatus(answer, 400, "saving needs the key");
  assert.deepEqual(await answer.json(), { error: "secret_encryption_unconfigured" });
  assert.equal(email.sent.length, 0);

  const saved = await save(draft("smtp", smtp({ password: SMTP_PASSWORD })));
  const [setting] = await target().database.db.select().from(instanceSetting);
  const [secret] = await target().database.db.select().from(instanceSecret);
  assert.ok(setting && secret);
  await at.database.db.insert(instanceSetting).values({ ...setting, updatedBy: null });
  await at.database.db.insert(instanceSecret).values({ ...secret, updatedBy: null });
  const read = (await (await adminGet(at, EMAIL_PATH, admin.cookie)).json()) as EmailConfiguration;
  assert.deepEqual(read.readiness, { encryptionKey: false, storedSecretReadable: false });
  assert.equal(read.transports.smtp.credentialConfigured, true);

  const issued = await adminPost(at, INVITATIONS_PATH, { email: "keyless@example.test" }, admin.cookie);
  const issuedBody = (await issued.json()) as LinkAnswer;
  assert.equal(issuedBody.delivery.status, "failed");
  assert.equal(issuedBody.delivery.code, "credential_unreadable");
  assert.match(issuedBody.link, /#token=/);

  const off = await adminPut(at, EMAIL_PATH, { revision: saved.revision, enabled: false }, admin.cookie);
  assertStatus(off, 200, "turning off needs no key");
  assert.equal(((await off.json()) as EmailConfiguration).enabled, false);
});

integration("a passing test stores the document, encrypts the secret and never returns it", async () => {
  const { result, lines } = await captureAudit(() =>
    save(
      draft("microsoft", microsoft({ clientSecret: GRAPH_SECRET }), {
        subjectPrefix: "[Acme]\r\nBcc: x@evil.example",
        replyTo: "help@acme.example",
      }),
    ),
  );
  assert.equal(result.enabled, true);
  assert.equal(result.revision, 1);
  assert.equal(result.transports.microsoft.credentialConfigured, true);
  assert.equal(result.verifiedAt, result.provenance?.at);
  assert.equal(JSON.stringify(result).includes(GRAPH_SECRET), false);
  assert.deepEqual(await view(), result);

  assert.equal(email.sent.length, 1);
  assert.equal(email.sent[0]?.message.to, TEST_RECIPIENT);
  assert.equal(email.sent[0]?.message.replyTo, "help@acme.example");
  assert.equal(email.sent[0]?.message.subject, "[Acme] Bcc: x@evil.example Artiflow test email");
  assert.deepEqual(email.sent[0]?.config, {
    transport: "microsoft",
    from: { name: "Acme Artiflow", address: "artiflow@acme.example" },
    tenantId: TENANT_ID,
    clientId: CLIENT_ID,
    clientSecret: GRAPH_SECRET,
  });

  const rows = await target().database.db.select().from(instanceSecret);
  assert.equal(rows[0]?.name, "email.microsoft.clientSecret");
  assert.equal(rows[0]?.ciphertext.includes(GRAPH_SECRET), false);
  assert.equal(JSON.stringify(await target().database.db.select().from(instanceSetting)).includes(GRAPH_SECRET), false);

  assert.equal(singleEventNamed(lines, "email.test.succeeded").providerMessageId, "fake-message-1");
  assert.equal(singleEventNamed(lines, "email.settings.updated").settingKey, "email.delivery");
  assertNoSensitiveContent(lines, [GRAPH_SECRET]);
});

integration("a failed test reports its cause and saves nothing", async () => {
  email.answer = { ok: false, code: "missing_consent", transient: false };
  const { lines } = await captureAudit(() =>
    refused(draft("microsoft", microsoft({ clientSecret: GRAPH_SECRET })), 400, "email_test_missing_consent"),
  );
  assert.equal((await view()).revision, null);
  assert.deepEqual(await storedSecrets(), []);
  assert.equal(singleEventNamed(lines, "email.test.failed").code, "missing_consent");
  assert.equal(eventsNamed(lines, "email.settings.updated").length, 0);
  assertNoSensitiveContent(lines, [GRAPH_SECRET]);

  email.reset();
  const saved = await save(draft("microsoft", microsoft({ clientSecret: GRAPH_SECRET })));
  email.answer = { ok: false, code: "invalid_credentials", transient: false };
  await refused(
    draft("microsoft", microsoft({ clientSecret: "another-secret" })),
    400,
    "email_test_invalid_credentials",
  );
  assert.deepEqual(await view(), saved, "the stored configuration is untouched");
  email.reset();
  await save(draft("microsoft", microsoft()));
  const [resent] = email.sent;
  assert.ok(resent?.config.transport === "microsoft");
  assert.equal(resent.config.clientSecret, GRAPH_SECRET, "the refused secret was never stored");
});

integration("switching transports keeps the other settings and secrets", async () => {
  await save(draft("microsoft", microsoft({ clientSecret: GRAPH_SECRET })));
  const googled = await save(draft("google", google({ serviceAccountKey: JSON.stringify(SERVICE_ACCOUNT) })));
  assert.deepEqual(googled.transports.google, {
    clientEmail: SERVICE_ACCOUNT.client_email,
    clientId: SERVICE_ACCOUNT.client_id,
    privateKeyId: SERVICE_ACCOUNT.private_key_id,
    sender: "artiflow@acme.example",
    credentialConfigured: true,
  });
  assert.equal(googled.transports.microsoft.tenantId, TENANT_ID);
  assert.equal(googled.transports.microsoft.credentialConfigured, true);
  await save(draft("smtp", smtp({ password: SMTP_PASSWORD })));
  const [, , relayed] = email.sent;
  assert.ok(relayed?.config.transport === "smtp");
  assert.equal(relayed.config.auth?.password, SMTP_PASSWORD, "the password is kept exactly as typed");
  assert.deepEqual(await storedSecrets(), [
    "email.google.privateKey",
    "email.microsoft.clientSecret",
    "email.smtp.password",
  ]);

  const back = await save(draft("google", google()));
  assert.equal(back.transport, "google");
  const last = email.sent.at(-1)?.config;
  assert.ok(last?.transport === "google");
  assert.equal(last.privateKey, PRIVATE_KEY);
});

integration("malformed fields are refused with their own code before any test is sent", async () => {
  const cases: [Draft, string][] = [
    [draft(null, {}), "email_transport_required"],
    [draft("carrier-pigeon", {}), "email_transport_required"],
    [draft("microsoft", microsoft({ tenantId: "acme", clientSecret: "s" })), "email_tenant_id_invalid"],
    [draft("microsoft", microsoft({ clientId: "acme", clientSecret: "s" })), "email_client_id_invalid"],
    [draft("microsoft", microsoft({ sender: "acme", clientSecret: "s" })), "email_sender_invalid"],
    [draft("microsoft", microsoft()), "email_credential_required"],
    [draft("google", google()), "email_credential_required"],
    [draft("google", google({ serviceAccountKey: "{}" })), "email_google_key_invalid"],
    [
      draft("google", google({ serviceAccountKey: JSON.stringify({ ...SERVICE_ACCOUNT, private_key: "nope" }) })),
      "email_google_key_invalid",
    ],
    [draft("smtp", smtp({ host: "smtp://acme:25" })), "email_smtp_host_invalid"],
    [draft("smtp", smtp({ port: 70000 })), "email_smtp_port_invalid"],
    [draft("smtp", smtp({ port: null })), "email_smtp_port_invalid"],
    [draft("smtp", smtp({ username: " " })), "email_smtp_username_required"],
    [draft("smtp", smtp()), "email_credential_required"],
    [draft("smtp", smtp({ username: null }), { replyTo: "nobody" }), "email_reply_to_invalid"],
    [draft("smtp", smtp({ username: null }), { testRecipient: "nobody" }), "email_test_recipient_invalid"],
  ];
  for (const [body, code] of cases) await refused(body, 400, code);
  await refused({ ...draft("smtp", smtp()), surprise: true }, 400, "invalid_body");
  assertStatus(await put({ revision: null, enabled: false, transport: "smtp" }), 400, "a disable carries nothing else");
  assert.equal(email.sent.length, 0);
  assert.equal((await view()).revision, null);
});

integration("a stale revision is refused before the test email and again on write", async () => {
  const saved = await save(draft("smtp", smtp({ username: null })));
  email.reset();
  const stale = await put(draft("smtp", smtp({ username: null }), { revision: null }));
  assertStatus(stale, 409, "a stale page is refused");
  assert.deepEqual(await stale.json(), { error: "revision_conflict" });
  assert.equal(email.sent.length, 0, "no test leaves for a stale page");

  email.onSend = async () => {
    email.onSend = null;
    assertStatus(await put({ revision: saved.revision, enabled: false }), 200, "another administrator turns it off");
  };
  const raced = await put(draft("microsoft", microsoft({ clientSecret: GRAPH_SECRET }), { revision: saved.revision }));
  assertStatus(raced, 409, "a change made during the test wins");
  const now = await view();
  assert.equal(now.enabled, false);
  assert.equal(now.transport, "smtp");
  assert.deepEqual(await storedSecrets(), [], "the losing save leaves no secret behind");
});

integration("a stored SMTP password never follows a new host or an unencrypted connection", async () => {
  await save(draft("smtp", smtp({ password: SMTP_PASSWORD })));
  email.reset();
  await refused(draft("smtp", smtp({ host: "evil.example" })), 400, "email_credential_reentry_required");
  await refused(draft("smtp", smtp({ tls: "none" })), 400, "email_credential_reentry_required");
  assert.equal(email.sent.length, 0);
  await save(draft("smtp", smtp({ host: "SMTP.acme.example", port: 465, tls: "implicit" })));

  await save(draft("microsoft", microsoft({ clientSecret: GRAPH_SECRET })));
  await refused(draft("smtp", smtp({ host: "evil.example" })), 400, "email_credential_reentry_required");

  await save(draft("smtp", smtp({ host: "evil.example", username: null })));
  assert.deepEqual(await storedSecrets(), ["email.microsoft.clientSecret"], "no authentication drops the password");
  await refused(draft("smtp", smtp({ host: "evil.example" })), 400, "email_credential_required");
});

integration("disabling keeps everything and skips every send until a test passes again", async () => {
  const saved = await save(draft("smtp", smtp({ password: SMTP_PASSWORD })));
  email.reset();
  const { result: off, lines } = await captureAudit(async () => {
    const response = await put({ revision: saved.revision, enabled: false });
    assertStatus(response, 200, "turning off is applied");
    return (await response.json()) as EmailConfiguration;
  });
  assert.equal(email.sent.length, 0, "no test is sent");
  assert.equal(off.revision, 2);
  assert.equal(off.verifiedAt, saved.verifiedAt);
  assert.deepEqual(off.transports, saved.transports);
  singleEventNamed(lines, "email.settings.updated");
  assert.deepEqual((await invite()).delivery, { status: "skipped" });

  email.answer = { ok: false, code: "tls_failed", transient: false };
  await refused(draft("smtp", smtp()), 400, "email_test_tls_failed");
  assert.equal((await view()).enabled, false, "a failed test leaves it off");
  email.reset();
  assert.equal((await save(draft("smtp", smtp()))).enabled, true);
});

integration("a configured instance emails the invitation link and the emailed link registers", async () => {
  await save(draft("smtp", smtp({ password: SMTP_PASSWORD })));
  email.reset();
  const { result: first, lines } = await captureAudit(() => invite());
  assert.deepEqual(first.delivery, { status: "sent", providerMessageId: "fake-message-1" });
  assert.equal(email.sent.length, 1);
  assert.equal(email.sent[0]?.message.to, first.invitation.email);
  assert.equal(linkIn(email.sent[0].message), first.link);
  const event = singleEventNamed(lines, "email.delivery.succeeded");
  assert.equal(event.subjectId, first.invitation.id);
  assert.equal(event.template, "invitation");
  assertNoSensitiveContent(lines, [tokenOf(first.link), SMTP_PASSWORD.trim()]);

  const again = await adminPost(target(), `${INVITATIONS_PATH}/${first.invitation.id}/regenerate`, {}, cookie());
  const second = (await again.json()) as InvitationAnswer;
  assert.equal(second.delivery.status, "sent");
  assert.equal(email.sent.length, 2);
  const emailed = linkIn(email.sent[1]?.message ?? { to: "", subject: "", text: "", html: "" });
  assert.equal(emailed, second.link);
  assert.equal(await previews(first.link), false, "the first emailed link is dead");
  assert.equal(await previews(emailed), true);
  const completed = await publicPost(target(), "/api/auth/registration/complete", {
    token: tokenOf(emailed),
    name: "Invited Person",
    password: `Invited-Password-${randomUUID()}`,
  });
  assertStatus(completed, 200, "the emailed link registers the account");

  for (const path of [INVITATIONS_PATH, "/api/admin/users"]) {
    const body = (await (await adminGet(target(), path, cookie())).json()) as { emailEnabled: boolean };
    assert.equal(body.emailEnabled, true, path);
  }
});

integration("a failed delivery keeps the invitation and its link, and leaks nothing", async () => {
  await save(draft("smtp", smtp({ password: SMTP_PASSWORD })));
  email.answer = { ok: false, code: "connection_failed", transient: false };
  const { result, lines } = await captureAudit(() => invite());
  assert.deepEqual(result.delivery, {
    status: "failed",
    code: "connection_failed",
    message: "This server could not connect to smtp.acme.example on port 587.",
  });
  assert.equal(await previews(result.link), true);
  const rows = await target()
    .database.db.select({ id: registrationInvite.id })
    .from(registrationInvite)
    .where(eq(registrationInvite.email, result.invitation.email));
  assert.equal(rows.length, 1);
  assert.equal(singleEventNamed(lines, "email.delivery.failed").code, "connection_failed");
  assertNoSensitiveContent(lines, [tokenOf(result.link), SMTP_PASSWORD.trim()]);

  email.onSend = () => Promise.reject(new Error(SMTP_PASSWORD));
  const thrown = await invite();
  assert.equal(thrown.delivery.status, "failed");
  assert.equal(JSON.stringify(thrown).includes(SMTP_PASSWORD.trim()), false);
  assert.equal(await previews(thrown.link), true);
});

integration("a reset link is emailed to the account, works once and is refused before any send otherwise", async () => {
  await save(draft("smtp", smtp({ username: null })));
  email.reset();
  const account = await seedTrustedAccount(target().database, {});
  const issue = (address: string) => adminPost(target(), RESET_LINKS_PATH, { email: address }, cookie());

  const { result: first, lines } = await captureAudit(
    async () => (await (await issue(account.email)).json()) as LinkAnswer,
  );
  assert.equal(first.delivery.status, "sent");
  assert.equal(singleEventNamed(lines, "email.delivery.succeeded").subjectId, account.userId);
  assertNoSensitiveContent(lines, [tokenOf(first.link)]);
  const second = (await (await issue(account.email)).json()) as LinkAnswer;
  assert.deepEqual(
    email.sent.map((sent) => [sent.message.to, linkIn(sent.message)]),
    [
      [account.email, first.link],
      [account.email, second.link],
    ],
  );
  const complete = (link: string) =>
    publicPost(target(), "/api/auth/password-reset/complete", {
      token: tokenOf(link),
      newPassword: `Reset-Password-${randomUUID()}`,
    });
  assert.notEqual((await complete(first.link)).status, 200, "re-issuing replaced the first link");
  assertStatus(await complete(second.link), 200, "the emailed link resets the password");
  assert.notEqual((await complete(second.link)).status, 200, "the link works once");

  email.reset();
  await target().database.db.update(user).set({ status: "deactivated" }).where(eq(user.id, account.userId));
  assertStatus(await issue(account.email), 409, "a deactivated account is refused");
  assertStatus(await issue("nobody@example.test"), 404, "an unknown address is refused");
  assert.equal(email.sent.length, 0);
});

type ConsoleRun = { outcome: Outcome; stderr: string };

async function consoleRun(kind: "invite" | "reset", address: string): Promise<ConsoleRun> {
  const written: string[] = [];
  const original = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: unknown) => written.push(String(chunk)) > 0) as typeof process.stderr.write;
  try {
    const outcome = await withAccounts(
      {
        ...process.env,
        DATABASE_URL: target().databaseUrl,
        ARTIFLOW_SECRET_ENCRYPTION_KEY: ENCODED_KEY,
      },
      "test",
      (deps) =>
        kind === "invite"
          ? executeInvite(deps, { email: address }, legacyWording("invitation", ""))
          : executeResetPassword(deps, { email: address }, legacyWording("password-reset", "")),
      email.createTransport,
    );
    return { outcome, stderr: written.join("") };
  } finally {
    process.stderr.write = original;
  }
}

integration("the console sends through the instance configuration and still answers the link", async () => {
  await save(draft("smtp", smtp({ password: SMTP_PASSWORD })));
  email.reset();
  const address = `console-${randomUUID()}@example.test`;
  const invited = await consoleRun("invite", address);
  assert.ok(invited.outcome.kind === "ok");
  const link = invited.outcome.lines[0] ?? "";
  assert.deepEqual(invited.outcome.lines, [link]);
  assert.deepEqual(invited.outcome.notes, [`invitation: email sent to ${address}.`]);
  assert.deepEqual(invited.outcome.result.delivery, { status: "sent", providerMessageId: "fake-message-1" });
  assert.equal(linkIn(email.sent[0]?.message ?? { to: "", subject: "", text: "", html: "" }), link);
  assert.equal(await previews(link), true);
  assert.match(invited.stderr, /"event":"email\.delivery\.succeeded","actorId":"console"/);
  assert.equal(invited.stderr.includes(tokenOf(link)), false);

  email.answer = { ok: false, code: "connection_failed", transient: false };
  const account = await seedTrustedAccount(target().database, {});
  const reset = await consoleRun("reset", account.email);
  assert.ok(reset.outcome.kind === "ok");
  assert.deepEqual(reset.outcome.notes, [
    `password-reset: the email to ${account.email} was not sent. This server could not connect to smtp.acme.example on port 587. The link is valid: share it yourself.`,
  ]);
  assert.match(reset.outcome.lines[0] ?? "", /\/reset-password#token=/);
  const tokens = await target()
    .database.db.select({ id: passwordResetToken.id })
    .from(passwordResetToken)
    .where(eq(passwordResetToken.userId, account.userId));
  assert.equal(tokens.length, 1);
});

integration("a shell without the key prints the link, says why no email left and exits 0", async () => {
  await save(draft("smtp", smtp({ password: SMTP_PASSWORD })));
  const address = `shell-${randomUUID()}@example.test`;
  const failed = target().command("user:invite", [address]);
  assert.equal(failed.status, 0, failed.stderr);
  assert.match(failed.stdout, /^\S+\/register#token=[A-Za-z0-9_-]{43}\n$/);
  assert.ok(
    failed.stderr.includes(
      `invitation: the email to ${address} was not sent. The stored email credential cannot be read with this environment's ARTIFLOW_SECRET_ENCRYPTION_KEY. The link is valid: share it yourself.\n`,
    ),
    failed.stderr,
  );
  assert.equal(failed.stderr.includes(tokenOf(failed.stdout.trim())), false);

  const json = target().command("arti", ["--json", "user", "invite", `json-${address}`]);
  assert.equal(json.status, 0, json.stderr);
  const answered = JSON.parse(json.stdout) as { result: { delivery?: EmailDelivery } };
  assert.equal(answered.result.delivery?.code, "credential_unreadable");

  await target().database.db.delete(instanceSetting).where(eq(instanceSetting.key, "email.delivery"));
  const plain = target().command("arti", ["--json", "user", "invite", `plain-${address}`]);
  assert.deepEqual(Object.keys((JSON.parse(plain.stdout) as { result: object }).result), ["email", "link"]);
});
