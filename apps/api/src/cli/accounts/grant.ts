import { EXIT } from "../core/exit-codes.ts";
import { fail, ok, type Outcome } from "../core/outcome.ts";
import type { AccountsDeps } from "./types.ts";
import type { Wording } from "./wording.ts";

export type GrantInput = { email: string };

export async function executeGrant(deps: AccountsDeps, input: GrantInput, wording: Wording): Promise<Outcome> {
  const result = await deps.store.grantAdministrator(input.email);
  if (result === "missing") {
    return fail(
      EXIT.refused,
      "account_not_found",
      `${wording.prefix}: no account exists for that address; invite it with ${wording.invite} first.`,
    );
  }
  return ok({ email: input.email, changed: result === "changed" }, []);
}
