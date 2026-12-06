import type { CommandContext } from "../core/command.ts";
import type { Outcome } from "../core/outcome.ts";
import { withAccounts } from "./database.ts";
import type { AccountsDeps } from "./types.ts";

export function runWithAccounts(
  context: CommandContext,
  prefix: string,
  work: (deps: AccountsDeps) => Promise<Outcome>,
): Promise<Outcome> {
  if (context.accounts !== undefined) return work(context.accounts);
  return withAccounts(context.target.env, prefix, work);
}
