import type {
  DisableEmailDeliveryRequest,
  EmailConfiguration,
  SaveEmailConfigurationRequest,
  UpdateEmailConfigurationRequest,
} from "@artiflow/contracts/admin";
import { emailDraftProblems, type EmailFailureCode, type EmailFieldErrorCode } from "@artiflow/contracts/email";
import {
  DEFAULT_EMAIL_DISPLAY_NAME,
  DEFAULT_SMTP_PORT,
  emailDeliveryDocumentReadSchema,
  emailTransportNameSchema,
  type EmailDeliveryDocument,
  type EmailTransportName,
} from "@artiflow/contracts/settings";

import type { AppDb, AppTx } from "../adapters/postgres/db/client.ts";
import { parseServiceAccountKey, type GoogleServiceAccount } from "../email/google.ts";
import { sendWithRetry } from "../email/send.ts";
import { renderTestEmail } from "../email/templates/test-message.ts";
import {
  loggedMessageId,
  singleLine,
  type EmailAddress,
  type EmailTransportConfig,
  type EmailTransportFactory,
} from "../email/transport.ts";
import type { UserRole } from "../identity/roles.ts";
import { recordAdminEvent } from "../logging/admin-events.ts";
import { SecretError, deleteSecret, readSecret, secretConfigured, writeSecret, type SecretKey } from "./secrets.ts";
import {
  EMAIL_DELIVERY_KEY,
  SettingRevisionConflictError,
  emailDeliverySetting,
  readRawSetting,
  writeSetting,
} from "./store.ts";

type Query = AppDb | AppTx;
type Transports = EmailDeliveryDocument["transports"];

export const EMAIL_SECRET_NAMES: Record<EmailTransportName, string> = {
  microsoft: "email.microsoft.clientSecret",
  google: "email.google.privateKey",
  smtp: "email.smtp.password",
};

export type EmailConfigurationErrorCode =
  EmailFieldErrorCode | "secret_encryption_unconfigured" | "email_secret_unreadable";

export class EmailConfigurationError extends Error {
  override name = "EmailConfigurationError";
  readonly code: EmailConfigurationErrorCode;

  constructor(code: EmailConfigurationErrorCode) {
    super(`the email configuration cannot be saved: ${code}`);
    this.code = code;
  }
}

export class EmailTestError extends Error {
  override name = "EmailTestError";
  readonly code: EmailFailureCode;

  constructor(code: EmailFailureCode) {
    super(`the test email was not sent: ${code}`);
    this.code = code;
  }
}

const EMPTY_TRANSPORTS: Transports = {
  microsoft: { tenantId: "", clientId: "", sender: "", secretName: "" },
  google: { clientEmail: "", clientId: "", privateKeyId: "", sender: "", secretName: "" },
  smtp: { host: "", port: DEFAULT_SMTP_PORT, tls: "starttls", username: null, sender: "", secretName: "" },
};

type StoredEmailDelivery = { revision: number | null; document: EmailDeliveryDocument | null };

async function readStored(db: Query): Promise<StoredEmailDelivery> {
  const stored = await readRawSetting(db, EMAIL_DELIVERY_KEY);
  if (stored === null) return { revision: null, document: null };
  const parsed = emailDeliveryDocumentReadSchema.safeParse(stored.value);
  return { revision: stored.revision, document: parsed.success ? parsed.data : null };
}

async function readableSecret(db: Query, name: string, key: SecretKey | null): Promise<string | null> {
  try {
    return await readSecret(db, name, key);
  } catch (error) {
    if (error instanceof SecretError) return null;
    throw error;
  }
}

function needsCredential(document: EmailDeliveryDocument): boolean {
  return document.transport !== "smtp" || document.transports.smtp.username !== null;
}

async function activeCredential(
  db: Query,
  document: EmailDeliveryDocument,
  key: SecretKey | null,
): Promise<{ readable: boolean; value: string }> {
  if (!needsCredential(document)) return { readable: true, value: "" };
  const { secretName } = document.transports[document.transport];
  const value = secretName === "" ? null : await readableSecret(db, secretName, key);
  return value === null ? { readable: false, value: "" } : { readable: true, value };
}

function transportConfigOf(document: EmailDeliveryDocument, credential: string): EmailTransportConfig {
  const { microsoft, google, smtp } = document.transports;
  const from = (address: string): EmailAddress => ({ name: singleLine(document.displayName), address });
  switch (document.transport) {
    case "microsoft":
      return {
        transport: "microsoft",
        from: from(microsoft.sender),
        tenantId: microsoft.tenantId,
        clientId: microsoft.clientId,
        clientSecret: credential,
      };
    case "google":
      return {
        transport: "google",
        from: from(google.sender),
        clientEmail: google.clientEmail,
        privateKeyId: google.privateKeyId,
        privateKey: credential,
      };
    case "smtp":
      return {
        transport: "smtp",
        from: from(smtp.sender),
        host: smtp.host,
        port: smtp.port,
        tls: smtp.tls,
        auth: smtp.username === null ? null : { username: smtp.username, password: credential },
      };
  }
}

export type EffectiveEmailDelivery =
  | { kind: "off" }
  | { kind: "unreadable"; document: EmailDeliveryDocument }
  | { kind: "ready"; document: EmailDeliveryDocument; config: EmailTransportConfig };

export async function readEffectiveEmailDelivery(input: {
  db: Query;
  key: SecretKey | null;
}): Promise<EffectiveEmailDelivery> {
  const { document } = await readStored(input.db);
  if (document === null || !document.enabled) return { kind: "off" };
  const credential = await activeCredential(input.db, document, input.key);
  if (!credential.readable) return { kind: "unreadable", document };
  return { kind: "ready", document, config: transportConfigOf(document, credential.value) };
}

export async function emailDeliveryEnabled(input: { db: Query; key: SecretKey | null }): Promise<boolean> {
  return (await readEffectiveEmailDelivery(input)).kind === "ready";
}

async function viewOf(
  db: Query,
  key: SecretKey | null,
  { revision, document }: StoredEmailDelivery,
): Promise<EmailConfiguration> {
  const { microsoft, google, smtp } = document?.transports ?? EMPTY_TRANSPORTS;
  const configured = async (name: string) => name !== "" && (await secretConfigured(db, name));
  return {
    revision,
    enabled: document?.enabled ?? false,
    transport: document?.transport ?? null,
    displayName: document?.displayName ?? DEFAULT_EMAIL_DISPLAY_NAME,
    replyTo: document?.replyTo ?? "",
    subjectPrefix: document?.subjectPrefix ?? "",
    transports: {
      microsoft: {
        tenantId: microsoft.tenantId,
        clientId: microsoft.clientId,
        sender: microsoft.sender,
        credentialConfigured: await configured(microsoft.secretName),
      },
      google: {
        clientEmail: google.clientEmail,
        clientId: google.clientId,
        privateKeyId: google.privateKeyId,
        sender: google.sender,
        credentialConfigured: await configured(google.secretName),
      },
      smtp: {
        host: smtp.host,
        port: smtp.port,
        tls: smtp.tls,
        username: smtp.username,
        sender: smtp.sender,
        credentialConfigured: await configured(smtp.secretName),
      },
    },
    readiness: {
      encryptionKey: key !== null,
      storedSecretReadable: document === null || (await activeCredential(db, document, key)).readable,
    },
    verifiedAt: document?.verifiedAt ?? null,
    provenance: document?.provenance ?? null,
  };
}

export async function readEmailConfiguration(input: { db: AppDb; key: SecretKey | null }): Promise<EmailConfiguration> {
  return await viewOf(input.db, input.key, await readStored(input.db));
}

type DraftCredential = { value: string; supplied: boolean };

type ResolvedDraft = { transports: Transports; credential: DraftCredential | null };

async function storedCredential(db: Query, name: string, key: SecretKey): Promise<DraftCredential> {
  if (name === "" || !(await secretConfigured(db, name))) {
    throw new EmailConfigurationError("email_credential_required");
  }
  const value = await readableSecret(db, name, key);
  if (value === null) throw new EmailConfigurationError("email_secret_unreadable");
  return { value, supplied: false };
}

async function resolveMicrosoft(
  db: Query,
  key: SecretKey,
  stored: Transports,
  draft: NonNullable<SaveEmailConfigurationRequest["transports"]["microsoft"]>,
): Promise<ResolvedDraft> {
  const supplied = draft.clientSecret?.trim() ?? "";
  const credential =
    supplied === ""
      ? await storedCredential(db, stored.microsoft.secretName, key)
      : { value: supplied, supplied: true };
  const microsoft = {
    tenantId: draft.tenantId.trim(),
    clientId: draft.clientId.trim(),
    sender: draft.sender.trim(),
    secretName: EMAIL_SECRET_NAMES.microsoft,
  };
  return { transports: { ...stored, microsoft }, credential };
}

async function resolveGoogle(
  db: Query,
  key: SecretKey,
  stored: Transports,
  draft: NonNullable<SaveEmailConfigurationRequest["transports"]["google"]>,
): Promise<ResolvedDraft> {
  const supplied = draft.serviceAccountKey?.trim() ?? "";
  let account: Omit<GoogleServiceAccount, "privateKey"> = stored.google;
  let credential: DraftCredential;
  if (supplied === "") {
    credential = await storedCredential(db, stored.google.secretName, key);
  } else {
    const parsed = parseServiceAccountKey(supplied);
    if (parsed === null) throw new EmailConfigurationError("email_google_key_invalid");
    account = parsed;
    credential = { value: parsed.privateKey, supplied: true };
  }
  const google = {
    clientEmail: account.clientEmail,
    clientId: account.clientId,
    privateKeyId: account.privateKeyId,
    sender: draft.sender.trim(),
    secretName: EMAIL_SECRET_NAMES.google,
  };
  return { transports: { ...stored, google }, credential };
}

async function resolveSmtp(
  db: Query,
  key: SecretKey,
  stored: Transports,
  draft: NonNullable<SaveEmailConfigurationRequest["transports"]["smtp"]>,
): Promise<ResolvedDraft> {
  const smtp = {
    host: draft.host.trim(),
    port: draft.port ?? DEFAULT_SMTP_PORT,
    tls: draft.tls,
    username: draft.username === null ? null : draft.username.trim(),
    sender: draft.sender.trim(),
    secretName: draft.username === null ? "" : EMAIL_SECRET_NAMES.smtp,
  };
  const transports = { ...stored, smtp };
  if (smtp.username === null) return { transports, credential: null };
  if (draft.password !== undefined && draft.password !== "") {
    return { transports, credential: { value: draft.password, supplied: true } };
  }
  const before = stored.smtp;
  const hostChanged = before.host.toLowerCase() !== smtp.host.toLowerCase();
  const securityDropped = before.tls !== "none" && smtp.tls === "none";
  if (before.secretName !== "" && (hostChanged || securityDropped)) {
    throw new EmailConfigurationError("email_credential_reentry_required");
  }
  return { transports, credential: await storedCredential(db, before.secretName, key) };
}

async function resolveDraft(
  db: Query,
  key: SecretKey,
  stored: Transports,
  change: SaveEmailConfigurationRequest,
): Promise<ResolvedDraft> {
  const { microsoft, google, smtp } = change.transports;
  if (change.transport === "microsoft" && microsoft !== undefined) return resolveMicrosoft(db, key, stored, microsoft);
  if (change.transport === "google" && google !== undefined) return resolveGoogle(db, key, stored, google);
  if (change.transport === "smtp" && smtp !== undefined) return resolveSmtp(db, key, stored, smtp);
  throw new EmailConfigurationError("email_transport_required");
}

export type UpdateEmailConfigurationInput = {
  db: AppDb;
  key: SecretKey | null;
  change: UpdateEmailConfigurationRequest;
  publicOrigin: string;
  actorId: string;
  actorRole: UserRole;
  createTransport: EmailTransportFactory;
  requestId?: string;
  now?: () => Date;
};

function recordSettingsUpdated(input: UpdateEmailConfigurationInput): void {
  recordAdminEvent({
    event: "email.settings.updated",
    actorId: input.actorId,
    actorRole: input.actorRole,
    settingKey: EMAIL_DELIVERY_KEY,
    outcome: "applied",
    ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
  });
}

async function disableDelivery(
  input: UpdateEmailConfigurationInput,
  change: DisableEmailDeliveryRequest,
  stored: StoredEmailDelivery,
): Promise<EmailConfiguration> {
  if (stored.document === null) return await viewOf(input.db, input.key, stored);
  const document: EmailDeliveryDocument = {
    ...stored.document,
    enabled: false,
    provenance: { source: "administrator", at: (input.now?.() ?? new Date()).toISOString() },
  };
  const written = await writeSetting(input.db, emailDeliverySetting, {
    value: document,
    expectedRevision: change.revision,
    updatedBy: input.actorId,
  });
  recordSettingsUpdated(input);
  return await viewOf(input.db, input.key, { revision: written.revision, document });
}

async function sendTest(
  input: UpdateEmailConfigurationInput,
  document: EmailDeliveryDocument,
  credential: string,
  recipient: string,
): Promise<void> {
  const { displayName, subjectPrefix, replyTo, transport } = document;
  const rendered = renderTestEmail({
    branding: { displayName, subjectPrefix, publicOrigin: input.publicOrigin },
  });
  const result = await sendWithRetry(input.createTransport(transportConfigOf(document, credential)), {
    to: recipient,
    ...rendered,
    ...(replyTo === "" ? {} : { replyTo }),
  });
  const common = {
    actorId: input.actorId,
    actorRole: input.actorRole,
    settingKey: EMAIL_DELIVERY_KEY,
    transport,
    ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
  };
  if (!result.ok) {
    recordAdminEvent({ ...common, event: "email.test.failed", outcome: "refused", code: result.code });
    throw new EmailTestError(result.code);
  }
  recordAdminEvent({
    ...common,
    event: "email.test.succeeded",
    outcome: "applied",
    ...loggedMessageId(result.providerMessageId),
  });
}

async function saveTested(
  input: UpdateEmailConfigurationInput,
  change: SaveEmailConfigurationRequest,
  stored: StoredEmailDelivery,
  key: SecretKey,
): Promise<EmailConfiguration> {
  const problem = emailDraftProblems(change)[0];
  if (problem !== undefined) throw new EmailConfigurationError(problem);
  const transport = emailTransportNameSchema.parse(change.transport);
  const draft = await resolveDraft(input.db, key, stored.document?.transports ?? EMPTY_TRANSPORTS, change);
  const documentAt = (at: string): EmailDeliveryDocument => ({
    enabled: true,
    transport,
    displayName: singleLine(change.displayName) || DEFAULT_EMAIL_DISPLAY_NAME,
    replyTo: change.replyTo.trim(),
    subjectPrefix: singleLine(change.subjectPrefix),
    transports: draft.transports,
    verifiedAt: at,
    provenance: { source: "administrator", at },
  });
  const now = () => (input.now?.() ?? new Date()).toISOString();

  await sendTest(input, documentAt(now()), draft.credential?.value ?? "", change.testRecipient.trim());

  const document = documentAt(now());
  const saved = await input.db.transaction(async (tx) => {
    const written = await writeSetting(tx, emailDeliverySetting, {
      value: document,
      expectedRevision: change.revision,
      updatedBy: input.actorId,
    });
    if (draft.credential?.supplied === true) {
      await writeSecret(tx, {
        name: EMAIL_SECRET_NAMES[transport],
        value: draft.credential.value,
        key,
        updatedBy: input.actorId,
      });
    }
    if (draft.credential === null) await deleteSecret(tx, EMAIL_SECRET_NAMES[transport]);
    return await viewOf(tx, key, { revision: written.revision, document });
  });
  recordSettingsUpdated(input);
  return saved;
}

export async function updateEmailConfiguration(input: UpdateEmailConfigurationInput): Promise<EmailConfiguration> {
  const { change, key } = input;
  if (change.enabled && key === null) throw new EmailConfigurationError("secret_encryption_unconfigured");
  const stored = await readStored(input.db);
  if (stored.revision !== change.revision) {
    throw new SettingRevisionConflictError(EMAIL_DELIVERY_KEY, change.revision, stored.revision);
  }
  if (!change.enabled) return await disableDelivery(input, change, stored);
  if (key === null) throw new EmailConfigurationError("secret_encryption_unconfigured");
  return await saveTested(input, change, stored, key);
}
