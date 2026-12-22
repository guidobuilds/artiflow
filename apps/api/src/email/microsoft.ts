import { isFailure, isRecord, overloadFailure, postToProvider, textOf, type FetchLike } from "./http.ts";
import {
  sendFailure,
  type EmailMessage,
  type EmailSendFailure,
  type EmailSendResult,
  type EmailTransport,
  type MicrosoftTransportConfig,
} from "./transport.ts";

const LOGIN_ORIGIN = "https://login.microsoftonline.com";
const GRAPH_ORIGIN = "https://graph.microsoft.com";
const SEND_ROLE = "Mail.Send";

const SECRET_REFUSED = new Set([7000215, 7000222]);
const TENANT_OR_APPLICATION_UNKNOWN = new Set([90002, 900023, 700016]);
const CONSENT_MISSING = new Set([65001]);

function tokenFailure(status: number, body: Record<string, unknown>): EmailSendFailure {
  const overloaded = overloadFailure(status);
  if (overloaded !== null) return overloaded;
  const codes = Array.isArray(body.error_codes) ? body.error_codes : [];
  const named = [...textOf(body.error_description).matchAll(/AADSTS(\d+)/g)].map((match) => Number(match[1]));
  const reported = [...codes, ...named];
  if (reported.some((code) => SECRET_REFUSED.has(code))) return sendFailure("invalid_credentials");
  if (reported.some((code) => TENANT_OR_APPLICATION_UNKNOWN.has(code))) return sendFailure("unknown_tenant");
  if (reported.some((code) => CONSENT_MISSING.has(code))) return sendFailure("missing_consent");
  if (reported.length === 0 && body.error === "invalid_client") return sendFailure("invalid_credentials");
  return sendFailure("rejected");
}

function tokenLacksSendRole(accessToken: string): boolean {
  try {
    const claims: unknown = JSON.parse(Buffer.from(accessToken.split(".")[1] ?? "", "base64url").toString("utf8"));
    if (!isRecord(claims)) return false;
    return !(Array.isArray(claims.roles) && claims.roles.includes(SEND_ROLE));
  } catch {
    return false;
  }
}

function graphFailure(status: number, body: Record<string, unknown>, accessToken: string): EmailSendFailure {
  const overloaded = overloadFailure(status);
  if (overloaded !== null) return overloaded;
  const code = isRecord(body.error) ? textOf(body.error.code) : "";
  if (code === "ErrorInvalidRecipients") return sendFailure("recipient_refused");
  if (status === 404 || code === "ErrorSendAsDenied") return sendFailure("unknown_mailbox");
  if (status === 403) return sendFailure(tokenLacksSendRole(accessToken) ? "missing_consent" : "unknown_mailbox");
  return sendFailure("rejected");
}

export class MicrosoftGraphTransport implements EmailTransport {
  readonly #config: MicrosoftTransportConfig;
  readonly #fetch: FetchLike;

  constructor(config: MicrosoftTransportConfig, fetcher: FetchLike = globalThis.fetch) {
    this.#config = config;
    this.#fetch = fetcher;
  }

  async send(message: EmailMessage, signal: AbortSignal): Promise<EmailSendResult> {
    const { tenantId, clientId, clientSecret, from } = this.#config;
    const token = await postToProvider(
      this.#fetch,
      `${LOGIN_ORIGIN}/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`,
      {
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: clientId,
          client_secret: clientSecret,
          scope: `${GRAPH_ORIGIN}/.default`,
        }).toString(),
        signal,
      },
    );
    if (isFailure(token)) return token;
    const accessToken = textOf(token.body.access_token);
    if (token.status !== 200 || accessToken === "") return tokenFailure(token.status, token.body);

    const sent = await postToProvider(
      this.#fetch,
      `${GRAPH_ORIGIN}/v1.0/users/${encodeURIComponent(from.address)}/sendMail`,
      {
        headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
        body: JSON.stringify({
          message: {
            subject: message.subject,
            body: { contentType: "HTML", content: message.html },
            from: { emailAddress: { name: from.name, address: from.address } },
            toRecipients: [{ emailAddress: { address: message.to } }],
            ...(message.replyTo === undefined ? {} : { replyTo: [{ emailAddress: { address: message.replyTo } }] }),
          },
          saveToSentItems: false,
        }),
        signal,
      },
    );
    if (isFailure(sent)) return sent;
    return sent.status === 202 ? { ok: true } : graphFailure(sent.status, sent.body, accessToken);
  }
}
