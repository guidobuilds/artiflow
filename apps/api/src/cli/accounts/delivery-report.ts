import type { EmailDelivery } from "@artiflow/contracts/email";

import type { Wording } from "./wording.ts";

export function deliveryResult(delivery: EmailDelivery | undefined): { delivery?: EmailDelivery } {
  return delivery === undefined || delivery.status === "skipped" ? {} : { delivery };
}

export function deliveryNotes(delivery: EmailDelivery | undefined, email: string, wording: Wording): string[] {
  if (delivery === undefined || delivery.status === "skipped") return [];
  if (delivery.status === "sent") return [`${wording.prefix}: email sent to ${email}.`];
  const cause = delivery.message === undefined ? "" : ` ${delivery.message}`;
  const summary =
    delivery.code === "timeout"
      ? `the email to ${email} may not have been sent.`
      : `the email to ${email} was not sent.`;
  return [`${wording.prefix}: ${summary}${cause} The link is valid: share it yourself.`];
}
