import { withAccounts } from "../cli/accounts/database.ts";
import { renderLegacy } from "../cli/accounts/legacy.ts";
import { parseEmailArgument } from "../cli/accounts/parse.ts";
import { executeResetPassword } from "../cli/accounts/reset-password.ts";
import { legacyWording } from "../cli/accounts/wording.ts";

const WORDING = legacyWording("password-reset", "usage: bun run user:reset-password EMAIL");
const HELP = `${WORDING.usageLine}
Print one single-use password reset URL for an existing account. The link expires in 1 hour.
An unknown account is refused: this command never creates accounts and never changes a password.`;

async function run(argv: string[]): Promise<number> {
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  const parsed = parseEmailArgument(argv, WORDING);
  if (!parsed.ok) return renderLegacy(parsed.outcome);
  const outcome = await withAccounts(process.env, WORDING.prefix, (deps) =>
    executeResetPassword(deps, parsed.input, WORDING),
  );
  return renderLegacy(outcome);
}

process.exitCode = await run(process.argv.slice(2));
