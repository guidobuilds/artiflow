import {
  emailConfigurationSchema,
  type EmailConfiguration,
  type SaveEmailConfigurationRequest,
  type UpdateEmailConfigurationRequest,
} from "@artiflow/contracts/admin";
import {
  EMAIL_FIELD_ERROR_CODES,
  EMAIL_TEST_ERROR_PREFIX,
  EMAIL_TRANSPORT_LABELS,
  emailDraftProblems,
  emailFailureCodeSchema,
  explainEmailFailure,
  type EmailFieldErrorCode,
} from "@artiflow/contracts/email";
import type { EmailTlsMode, EmailTransportName } from "@artiflow/contracts/settings";

import { manageRequest } from "../lib/auth-client.ts";

export type { EmailConfiguration, EmailFieldErrorCode, EmailTlsMode, EmailTransportName };

export const EMAIL_PATH = "/api/admin/email";
export const EMAIL_TRANSPORTS: readonly EmailTransportName[] = ["microsoft", "google", "smtp"];
export const TLS_LABELS: Record<EmailTlsMode, string> = {
  starttls: "STARTTLS",
  implicit: "Implicit TLS",
  none: "None",
};

type SecretDraft = { secret: string; changing: boolean };

export type EmailDraft = {
  transport: EmailTransportName | null;
  displayName: string;
  replyTo: string;
  subjectPrefix: string;
  microsoft: SecretDraft & { tenantId: string; clientId: string; sender: string };
  google: SecretDraft & { sender: string };
  smtp: SecretDraft & {
    host: string;
    port: string;
    tls: EmailTlsMode;
    authenticated: boolean;
    username: string;
    sender: string;
  };
  testRecipient: string;
};

export type EmailFieldErrors = Partial<Record<EmailFieldErrorCode, string>>;
export type SecretState = "none" | "stored" | "change" | "reentry" | "unreadable";

const SECRET_NOUNS: Record<EmailTransportName, string> = {
  microsoft: "client secret",
  google: "service account key",
  smtp: "password",
};

export function transportLabel(transport: EmailTransportName): string {
  return EMAIL_TRANSPORT_LABELS[transport];
}

export function secretNoun(transport: EmailTransportName): string {
  return SECRET_NOUNS[transport];
}

export function draftFromEmailConfiguration(configuration: EmailConfiguration, testRecipient = ""): EmailDraft {
  const { microsoft, google, smtp } = configuration.transports;
  const secret: SecretDraft = { secret: "", changing: false };
  return {
    transport: configuration.transport,
    displayName: configuration.displayName,
    replyTo: configuration.replyTo,
    subjectPrefix: configuration.subjectPrefix,
    microsoft: { ...secret, tenantId: microsoft.tenantId, clientId: microsoft.clientId, sender: microsoft.sender },
    google: { ...secret, sender: google.sender },
    smtp: {
      ...secret,
      host: smtp.host,
      port: String(smtp.port),
      tls: smtp.tls,
      authenticated: smtp.host === "" || smtp.username !== null,
      username: smtp.username ?? "",
      sender: smtp.sender,
    },
    testRecipient,
  };
}

function passwordBindingBroken(configuration: EmailConfiguration, draft: EmailDraft): boolean {
  const stored = configuration.transports.smtp;
  const hostChanged = stored.host.toLowerCase() !== draft.smtp.host.trim().toLowerCase();
  return hostChanged || (stored.tls !== "none" && draft.smtp.tls === "none");
}

export function secretState(
  configuration: EmailConfiguration,
  draft: EmailDraft,
  transport: EmailTransportName,
): SecretState {
  if (!configuration.transports[transport].credentialConfigured) return "none";
  if (configuration.transport === transport && !configuration.readiness.storedSecretReadable) return "unreadable";
  if (transport === "smtp" && passwordBindingBroken(configuration, draft)) return "reentry";
  return draft[transport].changing ? "change" : "stored";
}

function needsSecret(draft: EmailDraft, transport: EmailTransportName): boolean {
  return transport !== "smtp" || draft.smtp.authenticated;
}

function portOf(value: string): number | null {
  return /^\d{1,6}$/.test(value.trim()) ? Number(value.trim()) : null;
}

export function buildEmailSavePayload(
  configuration: EmailConfiguration,
  draft: EmailDraft,
): SaveEmailConfigurationRequest {
  const { transport } = draft;
  const open = transport !== null && secretState(configuration, draft, transport) !== "stored";
  const typed = transport === null || !open ? "" : draft[transport].secret;
  const { microsoft, google, smtp } = draft;
  return {
    revision: configuration.revision,
    enabled: true,
    transport,
    displayName: draft.displayName.trim(),
    replyTo: draft.replyTo.trim(),
    subjectPrefix: draft.subjectPrefix.trim(),
    transports: {
      ...(transport === "microsoft"
        ? {
            microsoft: {
              tenantId: microsoft.tenantId.trim(),
              clientId: microsoft.clientId.trim(),
              sender: microsoft.sender.trim(),
              ...(typed === "" ? {} : { clientSecret: typed }),
            },
          }
        : {}),
      ...(transport === "google"
        ? { google: { sender: google.sender.trim(), ...(typed === "" ? {} : { serviceAccountKey: typed }) } }
        : {}),
      ...(transport === "smtp"
        ? {
            smtp: {
              host: smtp.host.trim(),
              port: portOf(smtp.port),
              tls: smtp.tls,
              username: smtp.authenticated ? smtp.username.trim() : null,
              sender: smtp.sender.trim(),
              ...(typed === "" || !smtp.authenticated ? {} : { password: typed }),
            },
          }
        : {}),
    },
    testRecipient: draft.testRecipient.trim(),
  };
}

const FIELD_MESSAGES: Record<EmailFieldErrorCode, string> = {
  email_transport_required: "Choose how this instance sends email. Nothing was saved.",
  email_tenant_id_invalid: "That is not a tenant ID. It looks like 8f2c1d7e-5b0a-4c36-9e41-2a7d90b3c6f5.",
  email_client_id_invalid: "That is not a client ID. Copy the Application (client) ID, not the object ID.",
  email_credential_required: "Nothing is stored for this transport yet, so enter its credential.",
  email_credential_reentry_required:
    "The stored password is not reused for a new host or an unencrypted connection. Enter it again.",
  email_sender_invalid: "Enter one email address, such as artiflow@example.com.",
  email_google_key_invalid:
    "That is not a usable service account key. Paste the whole JSON file Google gave you, including its private key.",
  email_smtp_host_invalid: "Enter a hostname or IP address, without smtp:// or a port.",
  email_smtp_port_invalid: "Enter a port between 1 and 65535.",
  email_smtp_username_required: "Enter the username, or set authentication to None.",
  email_reply_to_invalid: "Enter one email address, or leave this empty.",
  email_test_recipient_invalid: "Enter the address that should receive the test email.",
};

export function emailFieldMessage(code: EmailFieldErrorCode): string {
  return FIELD_MESSAGES[code];
}

function missingSecretMessage(state: SecretState, transport: EmailTransportName): string {
  const noun = SECRET_NOUNS[transport];
  if (state === "change") return `Enter the new ${noun}, or keep the stored one.`;
  if (state === "unreadable") return `Enter the ${noun} again. The stored one cannot be read.`;
  return `Enter the ${noun}. Nothing is stored for this transport yet.`;
}

export function draftFieldErrors(configuration: EmailConfiguration, draft: EmailDraft): EmailFieldErrors {
  const errors: EmailFieldErrors = {};
  for (const code of emailDraftProblems(buildEmailSavePayload(configuration, draft))) {
    errors[code] = FIELD_MESSAGES[code];
  }
  const { transport } = draft;
  if (transport === null || !needsSecret(draft, transport)) return errors;
  const state = secretState(configuration, draft, transport);
  if (state === "stored" || draft[transport].secret.trim() !== "") return errors;
  if (state === "reentry") {
    errors.email_credential_reentry_required = FIELD_MESSAGES.email_credential_reentry_required;
  } else errors.email_credential_required = missingSecretMessage(state, transport);
  return errors;
}

const SIGN_IN_REQUIRED = "This browser has no signed-in account, so the email settings cannot be shown. Sign in first.";
const ANSWER_LOST =
  "The server's answer never arrived, so this page cannot tell whether the change was saved. Reload it to see what is stored.";
const UNRECOGNIZED =
  "The server refused that without a reason this page recognizes. Reload the page to see what is stored.";

const DISABLE_CONFLICT =
  "Another administrator saved a change first, so delivery was not disabled. The page now shows what is stored; set Email delivery to Disabled again if you still want it off.";

const REFUSALS: Record<string, string> = {
  administrator_required:
    "Only an administrator can manage email delivery. This page is not available to your account.",
  sign_in_required: SIGN_IN_REQUIRED,
  unauthorized: SIGN_IN_REQUIRED,
  secret_encryption_unconfigured:
    "This instance has no encryption key, so email cannot be configured. Add ARTIFLOW_SECRET_ENCRYPTION_KEY (32 bytes, base64) to the environment and restart the API, then save again.",
  revision_conflict:
    "Another administrator saved a change first, so yours was not saved. The page now shows what is stored; review it, enter your changes again and send a new test email.",
  email_secret_unreadable:
    "The stored credential cannot be read with this instance's encryption key. Enter it again, or restore the previous ARTIFLOW_SECRET_ENCRYPTION_KEY and restart the API. Nothing was saved.",
  invalid_body: "The server refused the request as incomplete. Nothing was saved.",
  network: ANSWER_LOST,
  unreadable_answer: ANSWER_LOST,
  http_502: ANSWER_LOST,
  http_504: ANSWER_LOST,
};

export function emailRefusalMessage(code: string): string {
  return REFUSALS[code] ?? UNRECOGNIZED;
}

export function testFailureMessage(code: string, draft: EmailDraft): string | null {
  if (!code.startsWith(EMAIL_TEST_ERROR_PREFIX) || draft.transport === null) return null;
  const parsed = emailFailureCodeSchema.safeParse(code.slice(EMAIL_TEST_ERROR_PREFIX.length));
  if (!parsed.success) return null;
  const { cause, fix } = explainEmailFailure(parsed.data, {
    transport: draft.transport,
    sender: draft[draft.transport].sender.trim(),
    recipient: draft.testRecipient.trim(),
    host: draft.smtp.host.trim(),
    port: portOf(draft.smtp.port) ?? 0,
  });
  return `${cause} ${fix} Nothing was saved.`;
}

export const FIELDS_NEED_ATTENTION = "Some fields need attention. No test email was sent and nothing was saved.";

function isFieldCode(code: string): code is EmailFieldErrorCode {
  return (EMAIL_FIELD_ERROR_CODES as readonly string[]).includes(code);
}

export type EmailReadFailure = { ok: false; code: string; error: string; signInRequired: boolean };
export type EmailRead = { ok: true; value: EmailConfiguration } | EmailReadFailure;
export type EmailSaveFailure = EmailReadFailure & {
  fields: EmailFieldErrors;
  refreshed: EmailConfiguration | null;
};
export type EmailSave = { ok: true; value: EmailConfiguration } | EmailSaveFailure;

export function parseEmailConfiguration(body: unknown): EmailConfiguration | null {
  const parsed = emailConfigurationSchema.safeParse(body);
  return parsed.success ? parsed.data : null;
}

export async function readEmailConfiguration(): Promise<EmailRead> {
  const result = await manageRequest(EMAIL_PATH, "GET", parseEmailConfiguration);
  if (result.ok) return result;
  const { code, signInRequired } = result;
  return { ok: false, code, error: emailRefusalMessage(code), signInRequired };
}

async function putConfiguration(body: UpdateEmailConfigurationRequest, draft: EmailDraft | null): Promise<EmailSave> {
  const result = await manageRequest(EMAIL_PATH, "PUT", parseEmailConfiguration, body);
  if (result.ok) return result;
  const { code, signInRequired } = result;
  const refused = { ok: false as const, code, signInRequired, fields: {}, refreshed: null };
  if (isFieldCode(code)) {
    const error = code === "email_transport_required" ? FIELD_MESSAGES[code] : FIELDS_NEED_ATTENTION;
    return { ...refused, error, fields: { [code]: FIELD_MESSAGES[code] } };
  }
  const conflicted = code === "revision_conflict";
  const specific = draft !== null ? testFailureMessage(code, draft) : conflicted ? DISABLE_CONFLICT : null;
  const error = specific ?? emailRefusalMessage(code);
  if (!conflicted) return { ...refused, error };
  const refreshed = await readEmailConfiguration();
  return { ...refused, error, refreshed: refreshed.ok ? refreshed.value : null };
}

export async function saveEmailConfiguration(configuration: EmailConfiguration, draft: EmailDraft): Promise<EmailSave> {
  const fields = draftFieldErrors(configuration, draft);
  if (Object.keys(fields).length > 0) {
    return {
      ok: false,
      code: "fields_invalid",
      error: FIELDS_NEED_ATTENTION,
      signInRequired: false,
      fields,
      refreshed: null,
    };
  }
  return await putConfiguration(buildEmailSavePayload(configuration, draft), draft);
}

export async function disableEmailDelivery(revision: number | null): Promise<EmailSave> {
  return await putConfiguration({ revision, enabled: false }, null);
}

export function dayOf(value: string): string {
  return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : "an unknown date";
}

export type DeliveryState = { label: string; delivering: boolean };

export function deliveryState(configuration: EmailConfiguration): DeliveryState {
  if (configuration.transport === null) return { label: "Not configured", delivering: false };
  if (!configuration.enabled) return { label: "Disabled", delivering: false };
  if (!configuration.readiness.storedSecretReadable) return { label: "Not delivering", delivering: false };
  return { label: transportLabel(configuration.transport), delivering: true };
}

const KEY_STEP = "Add ARTIFLOW_SECRET_ENCRYPTION_KEY (32 bytes, base64) to the environment and restart the API";
const RESTORE_STEP = "restore the previous ARTIFLOW_SECRET_ENCRYPTION_KEY and restart the API";

function keptStatement(configuration: EmailConfiguration, transport: EmailTransportName): string {
  const settings = `The ${transportLabel(transport)} settings`;
  return configuration.transports[transport].credentialConfigured
    ? `${settings} and ${SECRET_NOUNS[transport]} stay stored.`
    : `${settings} stay stored.`;
}

export function readinessStatement(configuration: EmailConfiguration): string | null {
  const { transport, enabled, readiness } = configuration;
  if (!readiness.encryptionKey) {
    if (transport === null) {
      return `This instance has no encryption key, so email cannot be configured. ${KEY_STEP}, then reload this page.`;
    }
    const effect =
      enabled && !readiness.storedSecretReadable
        ? "email cannot be sent and its settings cannot be changed"
        : "email settings cannot be changed";
    return `This instance has no encryption key, so ${effect}. ${KEY_STEP}, then reload this page. Email delivery can still be set to Disabled.`;
  }
  if (transport === null) return null;
  if (!enabled) {
    return `Email delivery is disabled. Invitations and reset links are not emailed: the one-time link appears on screen once, and you share it yourself, as before email was configured. ${keptStatement(configuration, transport)} Turning delivery back on needs a passing test email.`;
  }
  if (readiness.storedSecretReadable) return null;
  return `Email is configured but cannot be sent. The stored ${SECRET_NOUNS[transport]} cannot be read with this instance's encryption key. Enter it again below, or ${RESTORE_STEP}. Setting Email delivery to Disabled stops the failed attempts until then.`;
}

export function switchingStatement(configuration: EmailConfiguration, draft: EmailDraft): string | null {
  const { transport } = configuration;
  if (transport === null || draft.transport === null || draft.transport === transport) return null;
  if (!deliveryState(configuration).delivering) return null;
  const kept = configuration.transports[transport].credentialConfigured ? "settings and secret stay" : "settings stay";
  return `${transportLabel(transport)} keeps delivering until a test through ${transportLabel(draft.transport)} succeeds. Its ${kept} stored if you switch back.`;
}

export function savedNotice(configuration: EmailConfiguration, recipient: string): string {
  const provider = configuration.transport === null ? "The provider" : transportLabel(configuration.transport);
  return `Saved. ${provider} accepted the test email to ${recipient}, and invitations and reset links are now emailed. Check that inbox to confirm it arrived.`;
}

export function testingNotice(recipient: string): string {
  return `Sending a test email to ${recipient}. This can take up to half a minute. Nothing is saved yet.`;
}
