import { createPrivateKey, sign } from "node:crypto";

import MailComposer from "nodemailer/lib/mail-composer";

import { isFailure, isRecord, overloadFailure, postToProvider, textOf, type FetchLike } from "./http.ts";
import {
  sendFailure,
  type EmailAddress,
  type EmailMessage,
  type EmailSendFailure,
  type EmailSendResult,
  type EmailTransport,
  type GoogleTransportConfig,
} from "./transport.ts";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const GMAIL_ORIGIN = "https://gmail.googleapis.com";
const SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
const ASSERTION_LIFETIME_SECONDS = 3600;

const DELEGATION_REFUSED = new Set(["unauthorized_client", "access_denied", "admin_policy_enforced"]);
const CLIENT_REFUSED = new Set(["invalid_client", "deleted_client", "disabled_client"]);
const SHORT_LIMITS = new Set(["rateLimitExceeded", "userRateLimitExceeded"]);
const LONG_LIMITS = new Set(["dailyLimitExceeded", "quotaExceeded"]);

export type GoogleServiceAccount = {
  clientEmail: string;
  clientId: string;
  privateKeyId: string;
  privateKey: string;
};

export function parseServiceAccountKey(raw: string): GoogleServiceAccount | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.type !== "service_account") return null;
    const clientEmail = textOf(parsed.client_email).trim();
    const clientId = textOf(parsed.client_id).trim();
    const privateKeyId = textOf(parsed.private_key_id).trim();
    const privateKey = textOf(parsed.private_key);
    if (clientEmail === "" || clientId === "" || privateKeyId === "") return null;
    if (createPrivateKey(privateKey).asymmetricKeyType !== "rsa") return null;
    return { clientEmail, clientId, privateKeyId, privateKey };
  } catch {
    return null;
  }
}

function encoded(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function serviceAccountAssertion(config: GoogleTransportConfig, now: Date): string {
  const issuedAt = Math.floor(now.getTime() / 1000);
  const unsigned = `${encoded({ alg: "RS256", typ: "JWT", kid: config.privateKeyId })}.${encoded({
    iss: config.clientEmail,
    sub: config.from.address,
    scope: SEND_SCOPE,
    aud: TOKEN_URL,
    iat: issuedAt,
    exp: issuedAt + ASSERTION_LIFETIME_SECONDS,
  })}`;
  const signature = sign("RSA-SHA256", Buffer.from(unsigned), createPrivateKey(config.privateKey));
  return `${unsigned}.${signature.toString("base64url")}`;
}

export async function rawMessage(from: EmailAddress, message: EmailMessage): Promise<string> {
  const composed = new MailComposer({
    from,
    to: { name: "", address: message.to },
    ...(message.replyTo === undefined ? {} : { replyTo: { name: "", address: message.replyTo } }),
    subject: message.subject,
    text: message.text,
    html: message.html,
    newline: "windows",
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return (await composed.compile().build()).toString("base64url");
}

function tokenFailure(status: number, body: Record<string, unknown>): EmailSendFailure {
  const overloaded = overloadFailure(status);
  if (overloaded !== null) return overloaded;
  const error = textOf(body.error);
  if (DELEGATION_REFUSED.has(error)) return sendFailure("google_delegation_unauthorized");
  if (CLIENT_REFUSED.has(error)) return sendFailure("invalid_credentials");
  if (error === "invalid_grant") {
    const unknownUser = /not a valid email|invalid email|user id/i.test(textOf(body.error_description));
    return sendFailure(unknownUser ? "unknown_mailbox" : "invalid_credentials");
  }
  return sendFailure("rejected");
}

function gmailFailure(status: number, body: Record<string, unknown>): EmailSendFailure {
  const error = isRecord(body.error) ? body.error : {};
  const entries = [error.errors, error.details].flatMap((list) => (Array.isArray(list) ? list : []));
  const reasons = entries.filter(isRecord).map((entry) => textOf(entry.reason));
  if (reasons.some((reason) => reason === "accessNotConfigured" || reason === "SERVICE_DISABLED")) {
    return sendFailure("gmail_api_disabled");
  }
  if (reasons.some((reason) => SHORT_LIMITS.has(reason))) return sendFailure("rate_limited", true);
  if (reasons.some((reason) => LONG_LIMITS.has(reason))) return sendFailure("rate_limited");
  const overloaded = overloadFailure(status);
  if (overloaded !== null) return overloaded;
  if (reasons.some((reason) => reason === "insufficientPermissions" || reason === "ACCESS_TOKEN_SCOPE_INSUFFICIENT")) {
    return sendFailure("google_delegation_unauthorized");
  }
  if (status === 404 || reasons.includes("failedPrecondition")) return sendFailure("unknown_mailbox");
  if (status === 400 && /\bto header\b|recipient address/i.test(textOf(error.message))) {
    return sendFailure("recipient_refused");
  }
  return sendFailure("rejected");
}

export type GmailTransportOptions = { fetch?: FetchLike; now?: () => Date };

export class GmailTransport implements EmailTransport {
  readonly #config: GoogleTransportConfig;
  readonly #fetch: FetchLike;
  readonly #now: () => Date;

  constructor(config: GoogleTransportConfig, options: GmailTransportOptions = {}) {
    this.#config = config;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#now = options.now ?? (() => new Date());
  }

  async send(message: EmailMessage, signal: AbortSignal): Promise<EmailSendResult> {
    const token = await postToProvider(this.#fetch, TOKEN_URL, {
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: serviceAccountAssertion(this.#config, this.#now()),
      }).toString(),
      signal,
    });
    if (isFailure(token)) return token;
    const accessToken = textOf(token.body.access_token);
    if (token.status !== 200 || accessToken === "") return tokenFailure(token.status, token.body);

    const { from } = this.#config;
    const sent = await postToProvider(
      this.#fetch,
      `${GMAIL_ORIGIN}/gmail/v1/users/${encodeURIComponent(from.address)}/messages/send`,
      {
        headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
        body: JSON.stringify({ raw: await rawMessage(from, message) }),
        signal,
      },
    );
    if (isFailure(sent)) return sent;
    if (sent.status !== 200) return gmailFailure(sent.status, sent.body);
    const providerMessageId = textOf(sent.body.id);
    return providerMessageId === "" ? { ok: true } : { ok: true, providerMessageId };
  }
}
