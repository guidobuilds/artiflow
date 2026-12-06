import { ok, type Outcome } from "../core/outcome.ts";
import type { AccountsDeps } from "./types.ts";

export async function executeList(deps: AccountsDeps): Promise<Outcome> {
  const administrators = await deps.store.listAdministrators();
  return ok({ administrators }, administrators);
}
