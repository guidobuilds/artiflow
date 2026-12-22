import type { EmailFailureCode } from "@artiflow/contracts/email";
import type { EmailTlsMode } from "@artiflow/contracts/settings";

export type EmailAddress = { name: string; address: string };

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  html: string;
  replyTo?: string;
};

export type EmailSendFailure = { ok: false; code: EmailFailureCode; transient: boolean };
export type EmailSendResult = { ok: true; providerMessageId?: string } | EmailSendFailure;

export interface EmailTransport {
  send(message: EmailMessage, signal: AbortSignal): Promise<EmailSendResult>;
}

export type MicrosoftTransportConfig = {
  transport: "microsoft";
  from: EmailAddress;
  tenantId: string;
  clientId: string;
  clientSecret: string;
};

export type GoogleTransportConfig = {
  transport: "google";
  from: EmailAddress;
  clientEmail: string;
  privateKeyId: string;
  privateKey: string;
};

export type SmtpTransportConfig = {
  transport: "smtp";
  from: EmailAddress;
  host: string;
  port: number;
  tls: EmailTlsMode;
  auth: { username: string; password: string } | null;
};

export type EmailTransportConfig = MicrosoftTransportConfig | GoogleTransportConfig | SmtpTransportConfig;
export type EmailTransportFactory = (config: EmailTransportConfig) => EmailTransport;

export function sendFailure(code: EmailFailureCode, transient = false): EmailSendFailure {
  return { ok: false, code, transient };
}

export function singleLine(value: string): string {
  return value.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim();
}

const LOGGED_MESSAGE_ID_LENGTH = 200;

export function loggedMessageId(value: string | undefined): { providerMessageId?: string } {
  const safe = singleLine(value ?? "").slice(0, LOGGED_MESSAGE_ID_LENGTH);
  return safe === "" ? {} : { providerMessageId: safe };
}
