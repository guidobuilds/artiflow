import { withAccounts } from "../cli/accounts/database.ts";
import { executeGrant } from "../cli/accounts/grant.ts";
import { renderLegacy } from "../cli/accounts/legacy.ts";
import { parseEmailArgument } from "../cli/accounts/parse.ts";
import { legacyWording } from "../cli/accounts/wording.ts";

const WORDING = legacyWording("admin:grant", "usage: bun run admin:grant EMAIL");
const HELP = `${WORDING.usageLine}
Make an existing account an administrator. Use it to name the first administrator or to
recover an instance that has none.
An unknown address is refused: invite the person with user:invite first.`;

async function run(argv: string[]): Promise<number> {
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  const parsed = parseEmailArgument(argv, WORDING);
  if (!parsed.ok) return renderLegacy(parsed.outcome);
  const outcome = await withAccounts(process.env, WORDING.prefix, (deps) => executeGrant(deps, parsed.input, WORDING));
  return renderLegacy(outcome);
}

process.exitCode = await run(process.argv.slice(2));
