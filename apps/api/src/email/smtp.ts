import type { EmailTlsMode } from "@artiflow/contracts/settings";
import { createTransport } from "nodemailer";
import type { SendMailOptions } from "nodemailer/lib/mailer";
import type { SMTPTransportOptions } from "nodemailer/lib/smtp-transport";

import { isRecord, textOf } from "./http.ts";
import {
  sendFailure,
  type EmailMessage,
  type EmailSendFailure,
  type EmailSendResult,
  type EmailTransport,
  type SmtpTransportConfig,
} from "./transport.ts";

const PHASE_TIMEOUT_MS = 8_000;
const SOCKET_TIMEOUT_MS = 9_000;

const UNREACHABLE = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EADDRNOTAVAIL",
  "EPIPE",
  "ETIMEDOUT",
  "EACCES",
  "EPERM",
]);
const AUTHENTICATION_REQUIRED = new Set([530, 534, 535]);
const SENDER_REFUSED = /\b5\.7\.60\b|SendAsDenied|sender address rejected/i;

export type SmtpClient = {
  sendMail(message: SendMailOptions): Promise<{ messageId?: string }>;
  close(): void;
};
export type SmtpClientFactory = (options: SMTPTransportOptions) => SmtpClient;

export function smtpOptions(config: SmtpTransportConfig): SMTPTransportOptions {
  return {
    host: config.host,
    port: config.port,
    secure: config.tls === "implicit",
    requireTLS: config.tls === "starttls",
    ignoreTLS: config.tls === "none",
    ...(config.auth === null
      ? {}
      : { auth: { user: config.auth.username, pass: config.auth.password }, forceAuth: true }),
    connectionTimeout: PHASE_TIMEOUT_MS,
    greetingTimeout: PHASE_TIMEOUT_MS,
    dnsTimeout: PHASE_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

function connectionFailure(error: Record<string, unknown>, tls: EmailTlsMode): EmailSendFailure {
  const secured = tls !== "none";
  switch (error.code) {
    case "ETLS":
      return sendFailure("tls_failed");
    case "ETIMEDOUT":
      if (error.timeoutType === "CONNECT_TIMEOUT") return sendFailure("connection_failed", true);
      if (error.timeoutType === "UPGRADE_TIMEOUT") return sendFailure("tls_failed");
      if (error.timeoutType === "GREETING_TIMEOUT") {
        return secured ? sendFailure("tls_failed") : sendFailure("connection_failed", true);
      }
      return sendFailure("timeout", true);
    case "ESOCKET":
      return secured && !UNREACHABLE.has(textOf(error.originalCode))
        ? sendFailure("tls_failed")
        : sendFailure("connection_failed", true);
    default:
      return sendFailure("connection_failed", true);
  }
}

export function smtpFailure(error: unknown, tls: EmailTlsMode): EmailSendFailure {
  if (!isRecord(error)) return sendFailure("rejected");
  const status = typeof error.responseCode === "number" ? error.responseCode : 0;
  const command = textOf(error.command);
  switch (error.code) {
    case "EABORT":
      return sendFailure("timeout", true);
    case "ETLS":
      return sendFailure("tls_failed");
  }
  if (status >= 400 && status < 500) return sendFailure("rate_limited", true);
  if (SENDER_REFUSED.test(textOf(error.response))) return sendFailure("sender_refused");
  switch (error.code) {
    case "EAUTH":
      return sendFailure("invalid_credentials");
    case "EENVELOPE":
      if (AUTHENTICATION_REQUIRED.has(status)) return sendFailure("invalid_credentials");
      if (command === "MAIL FROM") return sendFailure("sender_refused");
      return sendFailure(command === "RCPT TO" ? "recipient_refused" : "rejected");
    case "ECONNECTION":
    case "ETIMEDOUT":
    case "ESOCKET":
    case "EDNS":
      return connectionFailure(error, tls);
    default:
      return sendFailure("rejected");
  }
}

export class SmtpTransport implements EmailTransport {
  readonly #config: SmtpTransportConfig;
  readonly #createClient: SmtpClientFactory;

  constructor(config: SmtpTransportConfig, createClient: SmtpClientFactory = (options) => createTransport(options)) {
    this.#config = config;
    this.#createClient = createClient;
  }

  async send(message: EmailMessage, signal: AbortSignal): Promise<EmailSendResult> {
    const client = this.#createClient(smtpOptions(this.#config));
    try {
      const sent = await client.sendMail({
        from: this.#config.from,
        to: { name: "", address: message.to },
        ...(message.replyTo === undefined ? {} : { replyTo: { name: "", address: message.replyTo } }),
        subject: message.subject,
        text: message.text,
        html: message.html,
        signal,
      });
      const providerMessageId = textOf(sent.messageId);
      return providerMessageId === "" ? { ok: true } : { ok: true, providerMessageId };
    } catch (error) {
      return signal.aborted ? sendFailure("timeout", true) : smtpFailure(error, this.#config.tls);
    } finally {
      client.close();
    }
  }
}
