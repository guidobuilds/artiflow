import { withAccounts } from "../cli/accounts/database.ts";
import { executeLifecycle } from "../cli/accounts/lifecycle.ts";
import { renderLegacy } from "../cli/accounts/legacy.ts";
import { parseEmailArgument } from "../cli/accounts/parse.ts";
import { legacyWording } from "../cli/accounts/wording.ts";

const WORDING = legacyWording("user:activate", "usage: bun run user:activate EMAIL");
const HELP = `${WORDING.usageLine}
Bring back the account that holds EMAIL after a deactivation, exactly as the users directory
does: the account is marked active again and can sign in with the methods the instance allows.
The sessions that ended stay ended and the public links that were revoked stay revoked; the
account signs in again, and a link that is still needed has to be published again.
An unknown address and an account that is already active are refused with nothing changed.`;

async function run(argv: string[]): Promise<number> {
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  const parsed = parseEmailArgument(argv, WORDING);
  if (!parsed.ok) return renderLegacy(parsed.outcome);
  const outcome = await withAccounts(process.env, WORDING.prefix, (deps) =>
    executeLifecycle(deps, { email: parsed.input.email, action: "activate" }, WORDING),
  );
  return renderLegacy(outcome);
}

process.exitCode = await run(process.argv.slice(2));
