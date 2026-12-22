import {
  explainEmailFailure,
  type EmailDelivery,
  type EmailDeliveryFailureCode,
  type EmailFailureContext,
} from "@artiflow/contracts/email";
import type { EmailDeliveryDocument } from "@artiflow/contracts/settings";

import type { AppDb } from "../adapters/postgres/db/client.ts";
import type { UserRole } from "../identity/roles.ts";
import { recordAdminEvent, type EmailDeliveryAdminEvent, type EmailTemplateId } from "../logging/admin-events.ts";
import { readEffectiveEmailDelivery } from "../settings/email-administration.ts";
import type { SecretKey } from "../settings/secrets.ts";
import { sendWithRetry, type SendPolicy } from "./send.ts";
import { renderInvitationEmail } from "./templates/invitation.ts";
import type { EmailBranding, RenderedEmail } from "./templates/layout.ts";
import { renderPasswordResetEmail } from "./templates/password-reset.ts";
import { loggedMessageId, type EmailTransportFactory } from "./transport.ts";

const UNREADABLE_CREDENTIAL =
  "The stored email credential cannot be read with this environment's ARTIFLOW_SECRET_ENCRYPTION_KEY.";
const INTERNAL_FAILURE = "This server could not prepare the email.";

export type EmailDeliveryDeps = {
  db: AppDb;
  key: SecretKey | null;
  publicOrigin: string;
  createTransport: EmailTransportFactory;
  record?: (event: EmailDeliveryAdminEvent) => void;
  policy?: SendPolicy;
};

export type LinkEmail = {
  to: string;
  link: string;
  subjectId: string;
  actorId: string;
  actorRole: UserRole | "console";
  requestId?: string;
};

type Renderer = (input: { to: string; link: string; branding: EmailBranding }) => RenderedEmail;

function failureContext(document: EmailDeliveryDocument, recipient: string): EmailFailureContext {
  const { host, port } = document.transports.smtp;
  return {
    transport: document.transport,
    sender: document.transports[document.transport].sender,
    recipient,
    host,
    port,
  };
}

async function deliver(
  deps: EmailDeliveryDeps,
  template: EmailTemplateId,
  render: Renderer,
  email: LinkEmail,
): Promise<EmailDelivery> {
  const effective = await readEffectiveEmailDelivery({ db: deps.db, key: deps.key });
  if (effective.kind === "off") return { status: "skipped" };

  const { document } = effective;
  const common = {
    actorId: email.actorId,
    actorRole: email.actorRole,
    subjectId: email.subjectId,
    template,
    transport: document.transport,
    ...(email.requestId === undefined ? {} : { requestId: email.requestId }),
  };
  const record = deps.record ?? recordAdminEvent;
  const failed = (code: EmailDeliveryFailureCode, message: string): EmailDelivery => {
    record({ ...common, event: "email.delivery.failed", outcome: "refused", code });
    return { status: "failed", code, message };
  };
  if (effective.kind === "unreadable") return failed("credential_unreadable", UNREADABLE_CREDENTIAL);

  const { displayName, subjectPrefix, replyTo } = document;
  const rendered = render({
    to: email.to,
    link: email.link,
    branding: { displayName, subjectPrefix, publicOrigin: deps.publicOrigin },
  });
  const result = await sendWithRetry(
    deps.createTransport(effective.config),
    { to: email.to, ...rendered, ...(replyTo === "" ? {} : { replyTo }) },
    deps.policy,
  );
  if (!result.ok) {
    return failed(result.code, explainEmailFailure(result.code, failureContext(document, email.to)).cause);
  }
  const messageId = loggedMessageId(result.providerMessageId);
  record({ ...common, event: "email.delivery.succeeded", outcome: "applied", ...messageId });
  return { status: "sent", ...messageId };
}

async function deliverSafely(
  deps: EmailDeliveryDeps,
  template: EmailTemplateId,
  render: Renderer,
  email: LinkEmail,
): Promise<EmailDelivery> {
  try {
    return await deliver(deps, template, render, email);
  } catch {
    return { status: "failed", code: "internal_error", message: INTERNAL_FAILURE };
  }
}

export function sendInvitationEmail(deps: EmailDeliveryDeps, email: LinkEmail): Promise<EmailDelivery> {
  return deliverSafely(deps, "invitation", renderInvitationEmail, email);
}

export function sendResetEmail(deps: EmailDeliveryDeps, email: LinkEmail): Promise<EmailDelivery> {
  return deliverSafely(deps, "password-reset", renderPasswordResetEmail, email);
}
