import { EXIT } from "../core/exit-codes.ts";
import { fail, ok, type Outcome } from "../core/outcome.ts";
import { deliveryNotes, deliveryResult } from "./delivery-report.ts";
import type { AccountsDeps } from "./types.ts";
import type { Wording } from "./wording.ts";

export type ResetPasswordInput = { email: string };

export async function executeResetPassword(
  deps: AccountsDeps,
  input: ResetPasswordInput,
  wording: Wording,
): Promise<Outcome> {
  const result = await deps.store.issueResetLink(input.email, deps.publicOrigin);
  if (result.kind === "no-account") {
    return fail(
      EXIT.refused,
      "account_not_found",
      `${wording.prefix}: no account exists for that address; this command never creates an account.`,
    );
  }
  return ok(
    { email: input.email, link: result.link, ...deliveryResult(result.delivery) },
    [result.link],
    deliveryNotes(result.delivery, input.email, wording),
  );
}
