import { withAccounts } from "../cli/accounts/database.ts";
import { executeInvite } from "../cli/accounts/invite.ts";
import { renderLegacy } from "../cli/accounts/legacy.ts";
import { parseEmailArgument } from "../cli/accounts/parse.ts";
import { legacyWording } from "../cli/accounts/wording.ts";

const WORDING = legacyWording("invitation", "usage: bun run user:invite EMAIL");
const HELP = `${WORDING.usageLine}
Print one single-use registration URL for EMAIL. The link expires in 24 hours.
An existing account is refused: this command never resets a password.`;

async function run(argv: string[]): Promise<number> {
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  const parsed = parseEmailArgument(argv, WORDING);
  if (!parsed.ok) return renderLegacy(parsed.outcome);
  const outcome = await withAccounts(process.env, WORDING.prefix, (deps) => executeInvite(deps, parsed.input, WORDING));
  return renderLegacy(outcome);
}

process.exitCode = await run(process.argv.slice(2));
