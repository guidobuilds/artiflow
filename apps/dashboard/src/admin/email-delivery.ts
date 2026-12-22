export type Delivery = { status: "sent" | "skipped" | "failed"; code: string; message: string };
export type DeliveryNotice = { tone: "status" | "alert"; text: string };
export type DeliveryKind = "invitation" | "reset";

const SKIPPED: Delivery = { status: "skipped", code: "", message: "" };
export const NOT_ATTEMPTED: { email: string; delivery: Delivery } = { email: "", delivery: SKIPPED };

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function parseDelivery(value: unknown): Delivery {
  if (typeof value !== "object" || value === null) return SKIPPED;
  const { status, code, message } = value as Record<string, unknown>;
  if (status !== "sent" && status !== "failed") return SKIPPED;
  return { status, code: textOf(code), message: textOf(message) };
}

const KINDS: Record<DeliveryKind, { title: string; valid: string }> = {
  invitation: { title: "Invitation", valid: "The invitation is valid: copy the link below and share it yourself" },
  reset: { title: "Reset", valid: "The reset link is valid: copy it below and send it yourself" },
};

export function deliveryNotice(kind: DeliveryKind, email: string, delivery: Delivery): DeliveryNotice | null {
  const { title, valid } = KINDS[kind];
  if (delivery.status === "skipped") return null;
  if (delivery.status === "sent") {
    return {
      tone: "status",
      text: `${title} email sent to ${email}. The provider accepted it, which does not confirm that it reached the inbox.`,
    };
  }
  if (delivery.code === "timeout") {
    return {
      tone: "alert",
      text: `The provider did not answer in time, so the ${kind} email to ${email} may not have been sent. ${valid} if the email does not arrive.`,
    };
  }
  const cause = delivery.message === "" ? "" : ` ${delivery.message}`;
  return { tone: "alert", text: `The ${kind} email to ${email} was not sent.${cause} ${valid}.` };
}

const KEEP_OPEN = "This can take up to half a minute. Keep this page open: the link appears here once.";

export function sendingInvitationNotice(email: string): string {
  return `Issuing the invitation and emailing it to ${email.trim()}. ${KEEP_OPEN}`;
}

export function sendingResetNotice(email: string): string {
  return `Issuing the reset link and emailing it to ${email}. ${KEEP_OPEN}`;
}

export function resetEmailedStatement(email: string): string {
  return `Issuing one emails it to ${email} and shows it here once.`;
}
