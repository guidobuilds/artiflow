import { withAccounts } from "../cli/accounts/database.ts";
import { executeLifecycle } from "../cli/accounts/lifecycle.ts";
import { renderLegacy } from "../cli/accounts/legacy.ts";
import { parseEmailArgument } from "../cli/accounts/parse.ts";
import { legacyWording } from "../cli/accounts/wording.ts";

const WORDING = legacyWording("user:deactivate", "usage: bun run user:deactivate EMAIL");
const HELP = `${WORDING.usageLine}
Cut the access of the account that holds EMAIL, exactly as the users directory does: the
account is marked deactivated, its sessions are deleted, the tokens issued to it are revoked
and the public links of its artifacts are revoked, all in one transaction.
Nothing is deleted. The artifacts, revisions, comments and share grants keep their rows.
An unknown address and an account that is already deactivated are refused with nothing changed.
The account is brought back with user:activate.`;

async function run(argv: string[]): Promise<number> {
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  const parsed = parseEmailArgument(argv, WORDING);
  if (!parsed.ok) return renderLegacy(parsed.outcome);
  const outcome = await withAccounts(process.env, WORDING.prefix, (deps) =>
    executeLifecycle(deps, { email: parsed.input.email, action: "deactivate" }, WORDING),
  );
  return renderLegacy(outcome);
}

process.exitCode = await run(process.argv.slice(2));
