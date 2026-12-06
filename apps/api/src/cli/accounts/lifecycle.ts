import { EXIT } from "../core/exit-codes.ts";
import { fail, ok, type Outcome } from "../core/outcome.ts";
import type { AccountsDeps } from "./types.ts";
import type { Wording } from "./wording.ts";

export type LifecycleAction = "deactivate" | "activate";

export type LifecycleInput = { email: string; action: LifecycleAction };

export async function executeLifecycle(deps: AccountsDeps, input: LifecycleInput, wording: Wording): Promise<Outcome> {
  const owner = await deps.store.findAccount(input.email);
  if (owner === null) {
    return fail(EXIT.refused, "account_not_found", `${wording.prefix}: no account exists for that address.`);
  }

  const result =
    input.action === "deactivate"
      ? await deps.store.deactivateAccount(owner.id)
      : await deps.store.reactivateAccount(owner.id);

  if (result === "missing") {
    return fail(EXIT.refused, "account_not_found", `${wording.prefix}: no account exists for that address.`);
  }
  if (result === "unchanged") {
    const state = input.action === "deactivate" ? "already deactivated" : "already active";
    return fail(EXIT.refused, "unchanged", `${wording.prefix}: that account is ${state}; nothing changed.`);
  }
  return ok({ email: input.email, changed: true }, []);
}
