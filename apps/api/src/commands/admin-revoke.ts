import { withAccounts } from "../cli/accounts/database.ts";
import { renderLegacy } from "../cli/accounts/legacy.ts";
import { parseEmailArgument } from "../cli/accounts/parse.ts";
import { executeRevoke } from "../cli/accounts/revoke.ts";
import { legacyWording } from "../cli/accounts/wording.ts";

const WORDING = legacyWording("admin:revoke", "usage: bun run admin:revoke EMAIL");
const HELP = `${WORDING.usageLine}
Return an existing administrator to the member role.
An unknown address and an account that is not an administrator are refused.`;

async function run(argv: string[]): Promise<number> {
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  const parsed = parseEmailArgument(argv, WORDING);
  if (!parsed.ok) return renderLegacy(parsed.outcome);
  const outcome = await withAccounts(process.env, WORDING.prefix, (deps) => executeRevoke(deps, parsed.input, WORDING));
  return renderLegacy(outcome);
}

process.exitCode = await run(process.argv.slice(2));
