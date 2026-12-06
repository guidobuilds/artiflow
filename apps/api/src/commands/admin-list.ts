import { withAccounts } from "../cli/accounts/database.ts";
import { renderLegacy } from "../cli/accounts/legacy.ts";
import { executeList } from "../cli/accounts/list.ts";
import { parseNoArguments } from "../cli/accounts/parse.ts";
import { legacyWording } from "../cli/accounts/wording.ts";

const WORDING = legacyWording("admin:list", "usage: bun run admin:list");
const HELP = `${WORDING.usageLine}
Print one email address per administrator, sorted by address.
An instance with no administrator prints nothing and exits 0.`;

async function run(argv: string[]): Promise<number> {
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  const parsed = parseNoArguments(argv, WORDING);
  if (!parsed.ok) return renderLegacy(parsed.outcome);
  const outcome = await withAccounts(process.env, WORDING.prefix, (deps) => executeList(deps));
  return renderLegacy(outcome);
}

process.exitCode = await run(process.argv.slice(2));
