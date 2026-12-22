import { EXIT } from "../core/exit-codes.ts";
import { fail, ok, type Outcome } from "../core/outcome.ts";
import { deliveryNotes, deliveryResult } from "./delivery-report.ts";
import type { AccountsDeps } from "./types.ts";
import type { Wording } from "./wording.ts";

export type InviteInput = { email: string };

export async function executeInvite(deps: AccountsDeps, input: InviteInput, wording: Wording): Promise<Outcome> {
  const result = await deps.store.invite(input.email, deps.publicOrigin);
  if (result.kind === "email-in-use") {
    return fail(
      EXIT.refused,
      "email_in_use",
      `${wording.prefix}: an account already exists for that address; this command never resets a password.`,
    );
  }
  return ok(
    { email: input.email, link: result.link, ...deliveryResult(result.delivery) },
    [result.link],
    deliveryNotes(result.delivery, input.email, wording),
  );
}
