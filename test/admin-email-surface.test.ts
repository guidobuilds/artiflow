import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";

import type { EmailConfiguration } from "@artiflow/contracts/admin";
import { EMAIL_FAILURE_CODES, EMAIL_FIELD_ERROR_CODES } from "@artiflow/contracts/email";
import {
  FIELDS_NEED_ATTENTION,
  buildEmailSavePayload,
  deliveryState,
  disableEmailDelivery,
  draftFieldErrors,
  draftFromEmailConfiguration,
  emailFieldMessage,
  emailRefusalMessage,
  parseEmailConfiguration,
  readinessStatement,
  saveEmailConfiguration,
  secretState,
  switchingStatement,
  testFailureMessage,
  type EmailDraft,
} from "../apps/dashboard/src/admin/admin-email-client.ts";
import { ADMIN_SECTION_GROUPS, adminSectionPath } from "../apps/dashboard/src/admin/admin-entry.ts";

const SRC = "../apps/dashboard/src";
const read = (path: string): string => readFileSync(new URL(`${SRC}/${path}`, import.meta.url), "utf8");
const realFetch = globalThis.fetch;
const AT = "2026-12-14T10:00:00.000Z";
const TENANT = "8f2c1d7e-5b0a-4c36-9e41-2a7d90b3c6f5";

type Call = { url: string; method: string; body: Record<string, unknown> };

function useFetch(...replies: { status?: number; body: unknown }[]): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const reply = replies[Math.min(calls.length, replies.length - 1)];
    calls.push({ url: String(input), method: init?.method ?? "", body: JSON.parse(String(init?.body ?? "{}")) });
    if (reply === undefined) throw new TypeError("offline");
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  }) as typeof fetch;
  return calls;
}

function configuration(overrides: Partial<EmailConfiguration> = {}): EmailConfiguration {
  return {
    revision: 3,
    enabled: true,
    transport: "microsoft",
    displayName: "Artiflow",
    replyTo: "",
    subjectPrefix: "",
    transports: {
      microsoft: { tenantId: TENANT, clientId: TENANT, sender: "artiflow@acme.example", credentialConfigured: true },
      google: { clientEmail: "", clientId: "", privateKeyId: "", sender: "", credentialConfigured: false },
      smtp: {
        host: "smtp.acme.example",
        port: 587,
        tls: "starttls",
        username: "relay",
        sender: "artiflow@acme.example",
        credentialConfigured: true,
      },
    },
    readiness: { encryptionKey: true, storedSecretReadable: true },
    verifiedAt: AT,
    provenance: { source: "administrator", at: AT },
    ...overrides,
  };
}

const UNCONFIGURED = configuration({
  revision: null,
  enabled: false,
  transport: null,
  transports: {
    microsoft: { tenantId: "", clientId: "", sender: "", credentialConfigured: false },
    google: { clientEmail: "", clientId: "", privateKeyId: "", sender: "", credentialConfigured: false },
    smtp: { host: "", port: 587, tls: "starttls", username: null, sender: "", credentialConfigured: false },
  },
  verifiedAt: null,
  provenance: null,
});

const draftOf = (stored = configuration(), patch: Partial<EmailDraft> = {}): EmailDraft => ({
  ...draftFromEmailConfiguration(stored, "it@acme.example"),
  ...patch,
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test("the page has its own route, navigation group and query key", () => {
  assert.equal(adminSectionPath("email"), "/admin/email");
  assert.deepEqual(ADMIN_SECTION_GROUPS, ["People", "Authentication", "Delivery"]);
  assert.match(read("router.tsx"), /path: "\/admin\/email",\s+beforeLoad: requireSession,\s+component: AdminEmailPage/);
  assert.match(read("admin/AdminEmailPage.tsx"), /useAdminConfiguration\(queryKeys\.admin\.email/);
});

test("a stored secret reads as configured until Change is pressed", () => {
  const stored = configuration();
  assert.equal(secretState(stored, draftOf(), "microsoft"), "stored");
  assert.equal(secretState(stored, draftOf(), "google"), "none");
  const typed = draftOf();
  typed.microsoft.secret = "typed";
  assert.equal("clientSecret" in (buildEmailSavePayload(stored, typed).transports.microsoft ?? {}), false);
  typed.microsoft.changing = true;
  assert.equal(secretState(stored, typed, "microsoft"), "change");
  assert.equal(buildEmailSavePayload(stored, typed).transports.microsoft?.clientSecret, "typed");
  typed.microsoft.secret = "";
  assert.match(draftFieldErrors(stored, typed).email_credential_required ?? "", /keep the stored one/);
});

test("a stored password is asked again for a new host or an unencrypted connection", () => {
  const stored = configuration({ transport: "smtp" });
  const same = draftOf(stored);
  assert.equal(secretState(stored, same, "smtp"), "stored");
  for (const patch of [{ host: "other.example" }, { tls: "none" as const }]) {
    const changed = draftOf(stored, { smtp: { ...same.smtp, ...patch } });
    assert.equal(secretState(stored, changed, "smtp"), "reentry");
    assert.ok(draftFieldErrors(stored, changed).email_credential_reentry_required);
  }
  const open = draftOf(stored, { smtp: { ...same.smtp, host: "relay.internal", authenticated: false } });
  assert.deepEqual(draftFieldErrors(stored, open), {}, "a relay without a login needs no password");
  assert.equal(buildEmailSavePayload(stored, open).transports.smtp?.username, null);
});

test("malformed fields are named together and nothing is sent", async () => {
  const calls = useFetch({ body: {} });
  const draft = draftOf(UNCONFIGURED, { transport: "microsoft", replyTo: "it at acme", testRecipient: "guido" });
  const result = await saveEmailConfiguration(UNCONFIGURED, draft);
  assert.equal(calls.length, 0);
  assert.ok(!result.ok);
  assert.equal(result.error, FIELDS_NEED_ATTENTION);
  assert.deepEqual(Object.keys(result.fields).sort(), [
    "email_client_id_invalid",
    "email_credential_required",
    "email_reply_to_invalid",
    "email_sender_invalid",
    "email_tenant_id_invalid",
    "email_test_recipient_invalid",
  ]);
});

test("saving sends only the chosen transport and adopts the stored view", async () => {
  const saved = configuration({ revision: 4 });
  const calls = useFetch({ body: saved });
  const result = await saveEmailConfiguration(configuration(), draftOf());
  assert.deepEqual(result, { ok: true, value: saved });
  assert.equal(calls[0]?.url, "/api/admin/email");
  assert.equal(calls[0]?.method, "PUT");
  assert.deepEqual(calls[0]?.body, {
    revision: 3,
    enabled: true,
    transport: "microsoft",
    displayName: "Artiflow",
    replyTo: "",
    subjectPrefix: "",
    transports: { microsoft: { tenantId: TENANT, clientId: TENANT, sender: "artiflow@acme.example" } },
    testRecipient: "it@acme.example",
  });
});

test("a failed test shows its cause and keeps the draft", async () => {
  useFetch({ status: 400, body: { error: "email_test_missing_consent" } });
  const result = await saveEmailConfiguration(configuration(), draftOf());
  assert.ok(!result.ok);
  assert.equal(
    result.error,
    "The Entra application is not allowed to send mail. Add the Mail.Send application permission and grant admin consent, or assign the Application Mail.Send role for this mailbox in Exchange Online, then try again. Nothing was saved.",
  );
  assert.equal(result.refreshed, null);
  for (const code of EMAIL_FAILURE_CODES) {
    assert.match(testFailureMessage(`email_test_${code}`, draftOf()) ?? "", /Nothing was saved\.$/, code);
  }
});

test("a field refused by the server lands on that field", async () => {
  useFetch({ status: 400, body: { error: "email_tenant_id_invalid" } });
  const result = await saveEmailConfiguration(configuration(), draftOf());
  assert.ok(!result.ok);
  assert.deepEqual(result.fields, { email_tenant_id_invalid: emailFieldMessage("email_tenant_id_invalid") });
  const forms = read("admin/admin-email-forms.tsx");
  for (const code of EMAIL_FIELD_ERROR_CODES) {
    if (code !== "email_transport_required") assert.ok(forms.includes(`errors.${code}`), code);
  }
});

test("a conflict reloads what is stored and a lost answer claims nothing", async () => {
  const theirs = configuration({ revision: 4, transport: "smtp" });
  const calls = useFetch({ status: 409, body: { error: "revision_conflict" } }, { body: theirs });
  const conflicted = await saveEmailConfiguration(configuration(), draftOf());
  assert.ok(!conflicted.ok);
  assert.deepEqual(conflicted.refreshed, theirs);
  assert.equal(calls[1]?.method, "GET");
  for (const code of ["network", "unreadable_answer", "http_502", "http_504"]) {
    assert.match(emailRefusalMessage(code), /cannot tell whether the change was saved/, code);
  }
  assert.doesNotMatch(emailRefusalMessage("internal_error"), /nothing was saved/i);
});

test("turning delivery off sends nothing but the revision", async () => {
  const calls = useFetch({ body: configuration({ enabled: false }) });
  assert.equal((await disableEmailDelivery(3)).ok, true);
  assert.deepEqual(calls[0]?.body, { revision: 3, enabled: false });

  useFetch({ status: 409, body: { error: "revision_conflict" } }, { body: configuration({ revision: 4 }) });
  const conflicted = await disableEmailDelivery(3);
  assert.ok(!conflicted.ok);
  assert.match(conflicted.error, /delivery was not disabled/);
  assert.equal(conflicted.refreshed?.revision, 4);
});

test("the state tag and the box say what happens to email now", () => {
  assert.deepEqual(deliveryState(UNCONFIGURED), { label: "Not configured", delivering: false });
  assert.deepEqual(deliveryState(configuration()), { label: "Microsoft 365", delivering: true });
  assert.equal(readinessStatement(configuration()), null);
  assert.equal(readinessStatement(UNCONFIGURED), null);

  const off = configuration({ enabled: false });
  assert.deepEqual(deliveryState(off), { label: "Disabled", delivering: false });
  assert.match(readinessStatement(off) ?? "", /settings and client secret stay stored/);

  const broken = configuration({ readiness: { encryptionKey: true, storedSecretReadable: false } });
  assert.deepEqual(deliveryState(broken), { label: "Not delivering", delivering: false });
  assert.match(readinessStatement(broken) ?? "", /cannot be sent/);
  assert.equal(secretState(broken, draftOf(broken), "microsoft"), "unreadable");

  const keyless = { ...UNCONFIGURED, readiness: { encryptionKey: false, storedSecretReadable: true } };
  assert.match(readinessStatement(keyless) ?? "", /ARTIFLOW_SECRET_ENCRYPTION_KEY/);

  assert.match(
    switchingStatement(configuration(), draftOf(configuration(), { transport: "smtp" })) ?? "",
    /Microsoft 365 keeps delivering until a test through SMTP succeeds/,
  );
  assert.equal(switchingStatement(configuration(), draftOf()), null);
});

test("an answer without the expected shape is refused, and an extra field is not", () => {
  assert.equal(parseEmailConfiguration({}), null);
  assert.equal(parseEmailConfiguration({ ...configuration(), transport: "pigeon" }), null);
  assert.deepEqual(parseEmailConfiguration({ ...configuration(), later: true }), configuration());
});

test("no secret reaches storage, a URL or a log", () => {
  for (const path of ["admin/AdminEmailPage.tsx", "admin/admin-email-client.ts", "admin/admin-email-forms.tsx"]) {
    assert.doesNotMatch(read(path), /localStorage|sessionStorage|indexedDB|document\.cookie|console\.\w+\(|sendBeacon/);
  }
});

test("the Microsoft checklist recommends RBAC for Applications and calls the policy legacy", () => {
  const forms = read("admin/admin-email-forms.tsx").replace(/\s+/g, " ");
  assert.match(forms, /RBAC for Applications, which Microsoft recommends/);
  assert.match(forms, /New-ApplicationAccessPolicy is the legacy alternative/);
  assert.match(forms, /skip steps 2 and 3, and remove that consent if it was already granted/);
});
