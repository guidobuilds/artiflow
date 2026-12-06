import type { PurgeContent } from "../../admin/purge.ts";
import { EXIT } from "../core/exit-codes.ts";
import { fail, ok, type Outcome } from "../core/outcome.ts";
import type { PurgeChoice } from "./parse.ts";
import type { AccountsDeps } from "./types.ts";
import type { Wording } from "./wording.ts";

export type PurgeExecuteInput = { email: string; content: PurgeChoice; confirmed: boolean };

export type PurgeExecuteOptions = {
  deps: AccountsDeps;
  input: PurgeExecuteInput;
  wording: Wording;
  confirm: () => Promise<boolean>;
  notConfirmed: Outcome;
};

export async function executePurge(options: PurgeExecuteOptions): Promise<Outcome> {
  const { deps, input, wording } = options;
  const owner = await deps.store.findAccount(input.email);
  if (owner === null) {
    return fail(EXIT.refused, "account_not_found", `${wording.prefix}: no account exists for that address.`);
  }

  let content: PurgeContent = { kind: "delete" };
  if (input.content.kind === "reassign") {
    const target = await deps.store.findAccount(input.content.email);
    if (target === null) {
      return fail(
        EXIT.refused,
        "target_not_found",
        `${wording.prefix}: no account exists for the reassignment target; nothing was purged.`,
      );
    }
    if (target.id === owner.id) {
      return fail(
        EXIT.refused,
        "same_account",
        `${wording.prefix}: the reassignment target is the same account; nothing was purged.`,
      );
    }
    content = { kind: "reassign", targetUserId: target.id };
  }

  if (!input.confirmed && !(await options.confirm())) return options.notConfirmed;

  const result = await deps.store.purgeAccount({ userId: owner.id, content });
  if (result === "missing") {
    return fail(EXIT.refused, "account_not_found", `${wording.prefix}: no account exists for that address.`);
  }
  if (result === "target-missing") {
    return fail(
      EXIT.refused,
      "target_not_found",
      `${wording.prefix}: no account exists for the reassignment target; nothing was purged.`,
    );
  }
  if (result === "same-account") {
    return fail(
      EXIT.refused,
      "same_account",
      `${wording.prefix}: the reassignment target is the same account; nothing was purged.`,
    );
  }
  return ok({ email: input.email, purged: true }, []);
}
