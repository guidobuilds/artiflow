import { z } from "zod";

import type { EmailTransportName } from "./settings.ts";

export const EMAIL_FAILURE_CODES = [
  "invalid_credentials",
  "missing_consent",
  "unknown_tenant",
  "unknown_mailbox",
  "google_delegation_unauthorized",
  "gmail_api_disabled",
  "connection_failed",
  "tls_failed",
  "sender_refused",
  "recipient_refused",
  "rate_limited",
  "timeout",
  "rejected",
] as const;

export const emailFailureCodeSchema = z.enum(EMAIL_FAILURE_CODES);
export type EmailFailureCode = z.infer<typeof emailFailureCodeSchema>;

export const emailDeliveryFailureCodeSchema = z.enum([
  ...EMAIL_FAILURE_CODES,
  "credential_unreadable",
  "internal_error",
]);
export type EmailDeliveryFailureCode = z.infer<typeof emailDeliveryFailureCodeSchema>;

export const EMAIL_FIELD_ERROR_CODES = [
  "email_transport_required",
  "email_tenant_id_invalid",
  "email_client_id_invalid",
  "email_credential_required",
  "email_credential_reentry_required",
  "email_sender_invalid",
  "email_google_key_invalid",
  "email_smtp_host_invalid",
  "email_smtp_port_invalid",
  "email_smtp_username_required",
  "email_reply_to_invalid",
  "email_test_recipient_invalid",
] as const;
export type EmailFieldErrorCode = (typeof EMAIL_FIELD_ERROR_CODES)[number];

export const EMAIL_TEST_ERROR_PREFIX = "email_test_";
export type EmailTestErrorCode = `${typeof EMAIL_TEST_ERROR_PREFIX}${EmailFailureCode}`;

export const emailDeliverySchema = z.strictObject({
  status: z.enum(["sent", "skipped", "failed"]),
  code: emailDeliveryFailureCodeSchema.optional(),
  message: z.string().min(1).optional(),
  providerMessageId: z.string().min(1).optional(),
});
export type EmailDelivery = z.infer<typeof emailDeliverySchema>;

export const EMAIL_TRANSPORT_LABELS: Record<EmailTransportName, string> = {
  microsoft: "Microsoft 365",
  google: "Google Workspace",
  smtp: "SMTP",
};

export type EmailFailureContext = {
  transport: EmailTransportName;
  sender: string;
  recipient: string;
  host: string;
  port: number;
};

export type EmailFailureExplanation = { cause: string; fix: string };

const REJECTED: EmailFailureExplanation = {
  cause: "The provider refused the message without a reason this page recognizes.",
  fix: "Check the settings above and the provider's own log, then try again.",
};

const CREDENTIALS: Record<EmailTransportName, EmailFailureExplanation> = {
  microsoft: {
    cause: "Microsoft 365 refused the client secret.",
    fix: "Check that you pasted the secret's value, not its ID, and that it has not expired.",
  },
  google: {
    cause: "Google refused the service account key.",
    fix: "The key may have been deleted or disabled, or this server's clock may be wrong. Create a new JSON key or correct the clock.",
  },
  smtp: {
    cause: "The mail server refused the username or password.",
    fix: "Check both with whoever runs the server. Some providers need an app password here.",
  },
};

function mailboxExplanation(context: EmailFailureContext): EmailFailureExplanation {
  if (context.transport === "google") {
    return {
      cause: `Google found no user ${context.sender} to send as.`,
      fix: "Use the address of an existing Workspace user, not a group.",
    };
  }
  return {
    cause: `Microsoft 365 refused to send as ${context.sender}.`,
    fix: "Check that the mailbox exists and that no access policy excludes it. A policy change can take more than an hour to apply.",
  };
}

function connectionExplanation(context: EmailFailureContext): EmailFailureExplanation {
  if (context.transport === "smtp") {
    return {
      cause: `This server could not connect to ${context.host} on port ${context.port}.`,
      fix: "Check the host, the port and this server's outbound network access.",
    };
  }
  return {
    cause: `This server could not reach ${EMAIL_TRANSPORT_LABELS[context.transport]}.`,
    fix: "Check its outbound network access, then try again.",
  };
}

export function explainEmailFailure(code: EmailFailureCode, context: EmailFailureContext): EmailFailureExplanation {
  switch (code) {
    case "invalid_credentials":
      return CREDENTIALS[context.transport];
    case "missing_consent":
      return {
        cause: "The Entra application is not allowed to send mail.",
        fix: "Add the Mail.Send application permission and grant admin consent, or assign the Application Mail.Send role for this mailbox in Exchange Online, then try again.",
      };
    case "unknown_tenant":
      return {
        cause: "Microsoft 365 found no such tenant, or no such application in it.",
        fix: "Copy both IDs again from the application's Overview page in Entra.",
      };
    case "unknown_mailbox":
      return mailboxExplanation(context);
    case "google_delegation_unauthorized":
      return {
        cause: "Google has not authorized this service account to send mail for your domain.",
        fix: "In the Admin console, add its numeric client ID with the gmail.send scope. A new authorization can take up to 24 hours to apply.",
      };
    case "gmail_api_disabled":
      return {
        cause: "The Gmail API is turned off in the service account's Cloud project.",
        fix: "Enable it in that project, wait a few minutes, then try again.",
      };
    case "connection_failed":
      return connectionExplanation(context);
    case "tls_failed":
      return {
        cause: "The mail server did not complete a secure connection.",
        fix: "Check that the TLS mode matches the port: 587 usually takes STARTTLS and 465 implicit TLS. A certificate this server does not trust is also refused.",
      };
    case "sender_refused":
      return {
        cause: `The mail server does not let this account send as ${context.sender}.`,
        fix: "Use a From address the account is allowed to send from.",
      };
    case "recipient_refused":
      return {
        cause: `The mail server refused the recipient ${context.recipient}.`,
        fix: "Check the address. Some relays only accept recipients in their own domain.",
      };
    case "rate_limited":
      return {
        cause: "The provider is limiting how many messages it accepts right now.",
        fix: "Wait a few minutes, then try again.",
      };
    case "timeout":
      return {
        cause: "The provider did not answer in time.",
        fix: "The test email may still arrive, but this page could not confirm it.",
      };
    case "rejected":
      return REJECTED;
  }
}

const EMAIL_ADDRESS = /^[^\s@<>"(),:;[\]\\]+@[^\s@<>"(),:;[\]\\]+\.[^\s@<>"(),:;[\]\\]+$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOST_LABEL = "[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?";
const HOST_NAME = new RegExp(`^(?:${HOST_LABEL}\\.)*${HOST_LABEL}$`, "i");
const IPV6 = /^[0-9a-f:.]*:[0-9a-f:.]*:[0-9a-f:.]*$/i;

export function isDeliverableAddress(value: string): boolean {
  return value.length <= 254 && EMAIL_ADDRESS.test(value);
}

function isMailHost(value: string): boolean {
  return value.length <= 253 && (HOST_NAME.test(value) || IPV6.test(value));
}

export type EmailDraftShape = {
  transport: string | null;
  replyTo: string;
  transports: {
    microsoft?: { tenantId: string; clientId: string; sender: string } | undefined;
    google?: { sender: string } | undefined;
    smtp?: { host: string; port: number | null; username: string | null; sender: string } | undefined;
  };
  testRecipient: string;
};

function transportProblems(draft: EmailDraftShape): EmailFieldErrorCode[] {
  const { microsoft, google, smtp } = draft.transports;
  const problems: EmailFieldErrorCode[] = [];
  if (draft.transport === "microsoft" && microsoft !== undefined) {
    if (!GUID.test(microsoft.tenantId.trim())) problems.push("email_tenant_id_invalid");
    if (!GUID.test(microsoft.clientId.trim())) problems.push("email_client_id_invalid");
    if (!isDeliverableAddress(microsoft.sender.trim())) problems.push("email_sender_invalid");
    return problems;
  }
  if (draft.transport === "google" && google !== undefined) {
    return isDeliverableAddress(google.sender.trim()) ? [] : ["email_sender_invalid"];
  }
  if (draft.transport === "smtp" && smtp !== undefined) {
    if (!isMailHost(smtp.host.trim())) problems.push("email_smtp_host_invalid");
    if (smtp.port === null || !Number.isInteger(smtp.port) || smtp.port < 1 || smtp.port > 65535) {
      problems.push("email_smtp_port_invalid");
    }
    if (smtp.username !== null && smtp.username.trim() === "") problems.push("email_smtp_username_required");
    if (!isDeliverableAddress(smtp.sender.trim())) problems.push("email_sender_invalid");
    return problems;
  }
  return ["email_transport_required"];
}

export function emailDraftProblems(draft: EmailDraftShape): EmailFieldErrorCode[] {
  const problems = transportProblems(draft);
  const replyTo = draft.replyTo.trim();
  if (replyTo !== "" && !isDeliverableAddress(replyTo)) problems.push("email_reply_to_invalid");
  if (!isDeliverableAddress(draft.testRecipient.trim())) problems.push("email_test_recipient_invalid");
  return problems;
}
