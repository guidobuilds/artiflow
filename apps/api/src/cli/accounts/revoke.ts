import { EXIT } from "../core/exit-codes.ts";
import { fail, ok, type Outcome } from "../core/outcome.ts";
import type { AccountsDeps } from "./types.ts";
import type { Wording } from "./wording.ts";

export type RevokeInput = { email: string };

export async function executeRevoke(deps: AccountsDeps, input: RevokeInput, wording: Wording): Promise<Outcome> {
  const result = await deps.store.revokeAdministrator(input.email);
  if (result === "missing") {
    return fail(EXIT.refused, "account_not_found", `${wording.prefix}: no account exists for that address.`);
  }
  if (result === "not-administrator") {
    return fail(
      EXIT.refused,
      "not_administrator",
      `${wording.prefix}: that account is not an administrator; nothing to revoke.`,
    );
  }
  return ok({ email: input.email, changed: result === "revoked" }, []);
}
