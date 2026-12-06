import { parseEmailArgument, parseNoArguments } from "../accounts/parse.ts";
import { runWithAccounts } from "../accounts/context.ts";
import { executeGrant } from "../accounts/grant.ts";
import { executeList } from "../accounts/list.ts";
import { executeRevoke } from "../accounts/revoke.ts";
import { artiWording } from "../accounts/wording.ts";
import type { CommandContext, CommandDef } from "../core/command.ts";
import type { Outcome } from "../core/outcome.ts";

const GRANT_WORDING = artiWording("admin grant", "admin grant EMAIL");
const REVOKE_WORDING = artiWording("admin revoke", "admin revoke EMAIL");
const LIST_WORDING = artiWording("admin list", "admin list");

const GRANT_HELP = `Make an existing account an administrator. Use it to name the first administrator or to
recover an instance that has none.
An unknown address is refused: invite the person with arti user invite first.`;

const REVOKE_HELP = `Return an existing administrator to the member role.
An unknown address and an account that is not an administrator are refused.`;

const LIST_HELP = `Print one email address per administrator, sorted by address.
An instance with no administrator prints nothing and exits 0.`;

async function runGrant(context: CommandContext, words: string[]): Promise<Outcome> {
  const parsed = parseEmailArgument(words, GRANT_WORDING);
  if (!parsed.ok) return parsed.outcome;
  return runWithAccounts(context, GRANT_WORDING.prefix, (deps) => executeGrant(deps, parsed.input, GRANT_WORDING));
}

async function runRevoke(context: CommandContext, words: string[]): Promise<Outcome> {
  const parsed = parseEmailArgument(words, REVOKE_WORDING);
  if (!parsed.ok) return parsed.outcome;
  return runWithAccounts(context, REVOKE_WORDING.prefix, (deps) => executeRevoke(deps, parsed.input, REVOKE_WORDING));
}

async function runList(context: CommandContext, words: string[]): Promise<Outcome> {
  const parsed = parseNoArguments(words, LIST_WORDING);
  if (!parsed.ok) return parsed.outcome;
  return runWithAccounts(context, LIST_WORDING.prefix, (deps) => executeList(deps));
}

export const adminCommands: CommandDef[] = [
  {
    path: ["admin", "list"],
    usage: "admin list",
    help: LIST_HELP,
    targets: ["direct", "compose"],
    forward: true,
    run: runList,
  },
  {
    path: ["admin", "grant"],
    usage: "admin grant EMAIL",
    help: GRANT_HELP,
    targets: ["direct", "compose"],
    forward: true,
    run: runGrant,
  },
  {
    path: ["admin", "revoke"],
    usage: "admin revoke EMAIL",
    help: REVOKE_HELP,
    targets: ["direct", "compose"],
    forward: true,
    run: runRevoke,
  },
];
