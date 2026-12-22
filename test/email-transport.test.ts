import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";

import type { SMTPTransportOptions } from "nodemailer/lib/smtp-transport";

import { EMAIL_FAILURE_CODES, explainEmailFailure } from "@artiflow/contracts/email";
import type { FetchLike } from "../apps/api/src/email/http.ts";
import { GmailTransport, parseServiceAccountKey } from "../apps/api/src/email/google.ts";
import { MicrosoftGraphTransport } from "../apps/api/src/email/microsoft.ts";
import { createEmailTransport } from "../apps/api/src/email/select.ts";
import { sendWithRetry } from "../apps/api/src/email/send.ts";
import { SmtpTransport, smtpFailure, smtpOptions, type SmtpClientFactory } from "../apps/api/src/email/smtp.ts";
import type {
  EmailSendResult,
  EmailTransport,
  GoogleTransportConfig,
  MicrosoftTransportConfig,
  SmtpTransportConfig,
} from "../apps/api/src/email/transport.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

const from = { name: "Artiflow", address: "artiflow@acme.example" };
const microsoft: MicrosoftTransportConfig = {
  transport: "microsoft",
  from,
  tenantId: "8f2c1d7e-5b0a-4c36-9e41-2a7d90b3c6f5",
  clientId: "c41b7e92-03df-4a68-b5d7-6e1f8a2094cb",
  clientSecret: "graph-secret",
};
const google: GoogleTransportConfig = {
  transport: "google",
  from,
  clientEmail: "mailer@project.iam.gserviceaccount.com",
  privateKeyId: "key-1",
  privateKey,
};
const smtp: SmtpTransportConfig = {
  transport: "smtp",
  from,
  host: "smtp.acme.example",
  port: 587,
  tls: "starttls",
  auth: { username: "relay", password: "smtp-secret" },
};
const message = {
  to: "ana@acme.example",
  subject: "Invitación a Artiflow",
  text: "Text body",
  html: "<p>HTML body</p>",
  replyTo: "it@acme.example",
};
const signal = () => new AbortController().signal;

type Call = { url: string; init: RequestInit };

function fakeFetch(...replies: { status: number; body?: unknown }[]): { calls: Call[]; fetch: FetchLike } {
  const calls: Call[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      const reply = replies[calls.length];
      calls.push({ url, init });
      if (reply === undefined) throw new TypeError("fetch failed");
      return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status });
    },
  };
}

function bodyOf(call: Call | undefined): string {
  return String(call?.init.body ?? "");
}

function codeOf(result: EmailSendResult): string {
  return result.ok ? "sent" : `${result.code}${result.transient ? ":transient" : ""}`;
}

function accessToken(roles: string[] | undefined): string {
  const claims = Buffer.from(JSON.stringify(roles === undefined ? {} : { roles })).toString("base64url");
  return `header.${claims}.signature`;
}

test("the transport follows the configured provider", () => {
  assert.ok(createEmailTransport(microsoft) instanceof MicrosoftGraphTransport);
  assert.ok(createEmailTransport(google) instanceof GmailTransport);
  assert.ok(createEmailTransport(smtp) instanceof SmtpTransport);
});

test("Microsoft Graph gets a client-credentials token and one sendMail call", async () => {
  const token = accessToken(["Mail.Send"]);
  const { calls, fetch } = fakeFetch({ status: 200, body: { access_token: token } }, { status: 202 });
  assert.deepEqual(await new MicrosoftGraphTransport(microsoft, fetch).send(message, signal()), { ok: true });

  assert.equal(calls[0]?.url, `https://login.microsoftonline.com/${microsoft.tenantId}/oauth2/v2.0/token`);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(bodyOf(calls[0]))), {
    grant_type: "client_credentials",
    client_id: microsoft.clientId,
    client_secret: "graph-secret",
    scope: "https://graph.microsoft.com/.default",
  });
  assert.equal(calls[1]?.url, "https://graph.microsoft.com/v1.0/users/artiflow%40acme.example/sendMail");
  assert.equal(new Headers(calls[1]?.init.headers).get("authorization"), `Bearer ${token}`);
  assert.deepEqual(JSON.parse(bodyOf(calls[1])), {
    message: {
      subject: message.subject,
      body: { contentType: "HTML", content: message.html },
      from: { emailAddress: from },
      toRecipients: [{ emailAddress: { address: message.to } }],
      replyTo: [{ emailAddress: { address: message.replyTo } }],
    },
    saveToSentItems: false,
  });
});

test("Microsoft token refusals name the secret, the tenant or the consent", async () => {
  const cases: [number, Record<string, unknown>, string][] = [
    [401, { error: "invalid_client", error_codes: [7000215] }, "invalid_credentials"],
    [401, { error: "invalid_client", error_description: "AADSTS7000222: expired" }, "invalid_credentials"],
    [400, { error: "invalid_request", error_codes: [90002] }, "unknown_tenant"],
    [400, { error: "unauthorized_client", error_codes: [700016] }, "unknown_tenant"],
    [400, { error: "invalid_grant", error_codes: [65001] }, "missing_consent"],
    [400, { error: "invalid_request" }, "rejected"],
    [429, {}, "rate_limited:transient"],
    [503, {}, "rejected:transient"],
  ];
  for (const [status, body, expected] of cases) {
    const { calls, fetch } = fakeFetch({ status, body });
    assert.equal(codeOf(await new MicrosoftGraphTransport(microsoft, fetch).send(message, signal())), expected);
    assert.equal(calls.length, 1, "no message is attempted without a token");
  }
});

test("a Graph 403 reads as missing consent only when the token lacks the role", async () => {
  const cases: [string[] | undefined, number, string, string][] = [
    [[], 403, "ErrorAccessDenied", "missing_consent"],
    [undefined, 403, "ErrorAccessDenied", "missing_consent"],
    [["Mail.Send"], 403, "ErrorAccessDenied", "unknown_mailbox"],
    [["Mail.Send"], 404, "ErrorInvalidUser", "unknown_mailbox"],
    [["Mail.Send"], 400, "ErrorInvalidRecipients", "recipient_refused"],
    [["Mail.Send"], 429, "ApplicationThrottled", "rate_limited:transient"],
    [["Mail.Send"], 503, "ServiceUnavailable", "rejected:transient"],
    [["Mail.Send"], 400, "ErrorOther", "rejected"],
  ];
  for (const [roles, status, code, expected] of cases) {
    const { fetch } = fakeFetch(
      { status: 200, body: { access_token: accessToken(roles) } },
      { status, body: { error: { code } } },
    );
    assert.equal(codeOf(await new MicrosoftGraphTransport(microsoft, fetch).send(message, signal())), expected);
  }
  const scoped = fakeFetch({ status: 200, body: { access_token: accessToken([]) } }, { status: 202 });
  assert.equal(
    codeOf(await new MicrosoftGraphTransport(microsoft, scoped.fetch).send(message, signal())),
    "sent",
    "a token without the role never blocks a send that Graph accepts",
  );
});

test("Gmail signs the assertion for the sender and posts one multipart message", async () => {
  const { calls, fetch } = fakeFetch(
    { status: 200, body: { access_token: "google-token" } },
    { status: 200, body: { id: "gmail-1" } },
  );
  const now = new Date("2026-12-01T10:00:00.000Z");
  const result = await new GmailTransport(google, { fetch, now: () => now }).send(message, signal());
  assert.deepEqual(result, { ok: true, providerMessageId: "gmail-1" });

  assert.equal(calls[0]?.url, "https://oauth2.googleapis.com/token");
  const form = new URLSearchParams(bodyOf(calls[0]));
  assert.equal(form.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
  const [header = "", claims = "", signature = ""] = (form.get("assertion") ?? "").split(".");
  assert.deepEqual(JSON.parse(Buffer.from(header, "base64url").toString()), { alg: "RS256", typ: "JWT", kid: "key-1" });
  assert.deepEqual(JSON.parse(Buffer.from(claims, "base64url").toString()), {
    iss: google.clientEmail,
    sub: from.address,
    scope: "https://www.googleapis.com/auth/gmail.send",
    aud: "https://oauth2.googleapis.com/token",
    iat: now.getTime() / 1000,
    exp: now.getTime() / 1000 + 3600,
  });
  assert.ok(
    verify("RSA-SHA256", Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, "base64url")),
    "the assertion verifies with the matching public key",
  );

  assert.equal(calls[1]?.url, "https://gmail.googleapis.com/gmail/v1/users/artiflow%40acme.example/messages/send");
  assert.equal(new Headers(calls[1]?.init.headers).get("authorization"), "Bearer google-token");
  const { raw } = JSON.parse(bodyOf(calls[1])) as { raw: string };
  assert.match(raw, /^[A-Za-z0-9_-]+$/, "the message is base64url without padding");
  const mime = Buffer.from(raw, "base64url").toString();
  assert.match(mime, /^From: Artiflow <artiflow@acme\.example>\r$/m);
  assert.match(mime, /^To: ana@acme\.example\r$/m);
  assert.match(mime, /^Reply-To: it@acme\.example\r$/m);
  assert.match(mime, /^Subject: =\?UTF-8\?/m);
  assert.match(mime, /Content-Type: multipart\/alternative/);
  assert.ok(mime.indexOf("text/plain") < mime.indexOf("text/html"));
});

test("a header value cannot smuggle another header into the Gmail message", async () => {
  const { calls, fetch } = fakeFetch({ status: 200, body: { access_token: "t" } }, { status: 200, body: { id: "1" } });
  const hostile = { ...google, from: { name: "Artiflow\r\nBcc: x@evil.example", address: from.address } };
  await new GmailTransport(hostile, { fetch }).send({ ...message, subject: "Hi\r\nBcc: x@evil.example" }, signal());
  const { raw } = JSON.parse(bodyOf(calls[1])) as { raw: string };
  assert.doesNotMatch(Buffer.from(raw, "base64url").toString(), /^Bcc:/im);
});

test("Google refusals separate the key, the user, the delegation and the API", async () => {
  const token: [number, Record<string, unknown>, string][] = [
    [400, { error: "invalid_grant", error_description: "Invalid JWT Signature." }, "invalid_credentials"],
    [
      400,
      { error: "invalid_grant", error_description: "Invalid JWT: Token must be a short-lived" },
      "invalid_credentials",
    ],
    [400, { error: "invalid_grant", error_description: "Invalid email or User ID" }, "unknown_mailbox"],
    [401, { error: "unauthorized_client" }, "google_delegation_unauthorized"],
    [403, { error: "access_denied" }, "google_delegation_unauthorized"],
    [401, { error: "disabled_client" }, "invalid_credentials"],
    [500, {}, "rejected:transient"],
  ];
  for (const [status, body, expected] of token) {
    const { fetch } = fakeFetch({ status, body });
    assert.equal(codeOf(await new GmailTransport(google, { fetch }).send(message, signal())), expected);
  }
  const send: [number, Record<string, unknown>, string][] = [
    [403, { errors: [{ reason: "accessNotConfigured" }] }, "gmail_api_disabled"],
    [403, { details: [{ reason: "SERVICE_DISABLED" }] }, "gmail_api_disabled"],
    [403, { errors: [{ reason: "userRateLimitExceeded" }] }, "rate_limited:transient"],
    [403, { errors: [{ reason: "dailyLimitExceeded" }] }, "rate_limited"],
    [429, {}, "rate_limited:transient"],
    [404, {}, "unknown_mailbox"],
    [400, { message: "Invalid To header" }, "recipient_refused"],
    [400, {}, "rejected"],
    [503, {}, "rejected:transient"],
  ];
  for (const [status, error, expected] of send) {
    const { fetch } = fakeFetch({ status: 200, body: { access_token: "t" } }, { status, body: { error } });
    assert.equal(codeOf(await new GmailTransport(google, { fetch }).send(message, signal())), expected);
  }
});

test("a service account key is accepted only with a usable private key", () => {
  const key = {
    type: "service_account",
    client_email: google.clientEmail,
    client_id: "117",
    private_key_id: "key-1",
    private_key: privateKey,
    token_uri: "https://evil.example/token",
  };
  assert.deepEqual(parseServiceAccountKey(JSON.stringify(key)), {
    clientEmail: google.clientEmail,
    clientId: "117",
    privateKeyId: "key-1",
    privateKey,
  });
  for (const broken of [
    "not json",
    "[]",
    JSON.stringify({ ...key, type: "authorized_user" }),
    JSON.stringify({ ...key, private_key: "-----BEGIN PRIVATE KEY-----\nnope\n-----END PRIVATE KEY-----" }),
    JSON.stringify({ ...key, client_id: undefined }),
  ]) {
    assert.equal(parseServiceAccountKey(broken), null);
  }
});

test("the SMTP options follow the TLS mode and never upgrade a none connection", () => {
  const modes = (["starttls", "implicit", "none"] as const).map((tls) => smtpOptions({ ...smtp, tls }));
  assert.deepEqual(
    modes.map(({ secure, requireTLS, ignoreTLS }) => ({ secure, requireTLS, ignoreTLS })),
    [
      { secure: false, requireTLS: true, ignoreTLS: false },
      { secure: true, requireTLS: false, ignoreTLS: false },
      { secure: false, requireTLS: false, ignoreTLS: true },
    ],
  );
  assert.deepEqual(modes[0]?.auth, { user: "relay", pass: "smtp-secret" });
  assert.equal("auth" in smtpOptions({ ...smtp, auth: null }), false);
});

test("SMTP sends one message with address objects and closes the connection", async () => {
  const seen: { options: SMTPTransportOptions[]; messages: unknown[]; closed: number } = {
    options: [],
    messages: [],
    closed: 0,
  };
  const factory: SmtpClientFactory = (options) => {
    seen.options.push(options);
    return {
      sendMail: async (mail) => {
        seen.messages.push(mail);
        return { messageId: "<1@acme.example>" };
      },
      close: () => void (seen.closed += 1),
    };
  };
  const abort = signal();
  assert.deepEqual(await new SmtpTransport(smtp, factory).send(message, abort), {
    ok: true,
    providerMessageId: "<1@acme.example>",
  });
  assert.deepEqual(seen.messages, [
    {
      from,
      to: { name: "", address: message.to },
      replyTo: { name: "", address: message.replyTo },
      subject: message.subject,
      text: message.text,
      html: message.html,
      signal: abort,
    },
  ]);
  assert.equal(seen.closed, 1);
});

test("SMTP errors map to one cause, and only temporary ones are retried", () => {
  const cases: [Record<string, unknown>, "starttls" | "none", string][] = [
    [{ code: "EAUTH", responseCode: 535 }, "starttls", "invalid_credentials"],
    [{ code: "EAUTH", responseCode: 454 }, "starttls", "rate_limited:transient"],
    [{ code: "ESOCKET", originalCode: "ECONNREFUSED" }, "starttls", "connection_failed:transient"],
    [{ code: "EDNS", originalCode: "ENOTFOUND" }, "starttls", "connection_failed:transient"],
    [{ code: "ETIMEDOUT", timeoutType: "CONNECT_TIMEOUT" }, "starttls", "connection_failed:transient"],
    [{ code: "ETIMEDOUT", timeoutType: "GREETING_TIMEOUT" }, "starttls", "tls_failed"],
    [{ code: "ETIMEDOUT", timeoutType: "SOCKET_TIMEOUT" }, "none", "timeout:transient"],
    [{ code: "ETLS", responseCode: 454 }, "starttls", "tls_failed"],
    [{ code: "ESOCKET", originalCode: "DEPTH_ZERO_SELF_SIGNED_CERT" }, "starttls", "tls_failed"],
    [{ code: "ESOCKET" }, "none", "connection_failed:transient"],
    [{ code: "EENVELOPE", command: "MAIL FROM", responseCode: 553 }, "starttls", "sender_refused"],
    [{ code: "EENVELOPE", command: "MAIL FROM", responseCode: 530 }, "starttls", "invalid_credentials"],
    [{ code: "EENVELOPE", command: "RCPT TO", responseCode: 550 }, "starttls", "recipient_refused"],
    [{ code: "EENVELOPE", command: "RCPT TO", responseCode: 451 }, "starttls", "rate_limited:transient"],
    [{ code: "EMESSAGE", command: "DATA", responseCode: 554 }, "starttls", "rejected"],
    [
      { code: "EMESSAGE", responseCode: 554, response: "554 5.7.60 SMTP; Client does not have permissions" },
      "starttls",
      "sender_refused",
    ],
    [{ code: "EABORT" }, "starttls", "timeout:transient"],
  ];
  for (const [error, tls, expected] of cases) {
    assert.equal(codeOf(smtpFailure(Object.assign(new Error("x"), error), tls)), expected, JSON.stringify(error));
  }
});

function scripted(...results: EmailSendResult[]): { transport: EmailTransport; attempts: () => number } {
  let attempts = 0;
  return {
    attempts: () => attempts,
    transport: { send: async () => results[Math.min(attempts++, results.length - 1)] ?? { ok: true } },
  };
}

test("a temporary failure is retried once and a permanent one never", async () => {
  const policy = { retryDelayMs: 1 };
  const temporary: EmailSendResult = { ok: false, code: "connection_failed", transient: true };
  const recovered = scripted(temporary, { ok: true });
  assert.equal(codeOf(await sendWithRetry(recovered.transport, message, policy)), "sent");
  assert.equal(recovered.attempts(), 2);

  const down = scripted(temporary);
  assert.equal(codeOf(await sendWithRetry(down.transport, message, policy)), "connection_failed:transient");
  assert.equal(down.attempts(), 2, "two attempts at most");

  const refused = scripted({ ok: false, code: "invalid_credentials", transient: false });
  assert.equal(codeOf(await sendWithRetry(refused.transport, message, policy)), "invalid_credentials");
  assert.equal(refused.attempts(), 1);
});

test("an attempt that never answers is aborted at the limit and a throw becomes a failure", async () => {
  const aborted: boolean[] = [];
  const silent: EmailTransport = {
    send: (_message, given) =>
      new Promise(() => given.addEventListener("abort", () => aborted.push(given.aborted), { once: true })),
  };
  const result = await sendWithRetry(silent, message, { attemptTimeoutMs: 10, retryDelayMs: 1 });
  assert.equal(codeOf(result), "timeout:transient");
  assert.deepEqual(aborted, [true, true]);

  const throwing: EmailTransport = { send: async () => Promise.reject(new Error("graph-secret")) };
  assert.deepEqual(await sendWithRetry(throwing, message), { ok: false, code: "rejected", transient: false });
});

test("an HTTP provider that cannot be reached is a connection failure and an aborted call a timeout", async () => {
  const { fetch } = fakeFetch();
  assert.equal(
    codeOf(await new MicrosoftGraphTransport(microsoft, fetch).send(message, signal())),
    "connection_failed:transient",
  );
  assert.equal(
    codeOf(await new GmailTransport(google, { fetch }).send(message, AbortSignal.abort())),
    "timeout:transient",
  );
});

test("every cause has a sentence and a fix for every transport", () => {
  for (const code of EMAIL_FAILURE_CODES) {
    for (const transport of ["microsoft", "google", "smtp"] as const) {
      const told = explainEmailFailure(code, {
        transport,
        sender: from.address,
        recipient: message.to,
        host: smtp.host,
        port: smtp.port,
      });
      assert.match(told.cause, /\.$/);
      assert.match(told.fix, /\.$/);
    }
  }
});
