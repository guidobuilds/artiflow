import { readSync } from "node:fs";

import { withAccounts } from "../cli/accounts/database.ts";
import { renderLegacy } from "../cli/accounts/legacy.ts";
import { parsePurgeArguments } from "../cli/accounts/parse.ts";
import { executePurge } from "../cli/accounts/purge.ts";
import { legacyWording } from "../cli/accounts/wording.ts";
import { EXIT } from "../cli/core/exit-codes.ts";
import { fail } from "../cli/core/outcome.ts";
import { canonicalizeEmail } from "../invites/token.ts";

const WORDING = legacyWording(
  "user:purge",
  "usage: bun run user:purge EMAIL (--reassign-to EMAIL | --delete-content) [--yes]",
);
const HELP = `${WORDING.usageLine}
Delete the account of EMAIL together with its identities, sessions, issued tokens, pending
invitation and reset links, and its share grants.
Pass --reassign-to EMAIL to give the artifacts, revisions, comments and public links of that
account to another existing account, so the people they were shared with keep opening them.
Pass --delete-content to delete those artifacts, revisions, comments and public links instead.
The purge asks for the address to be typed again unless --yes is passed. It is never available
from the interface.`;
const NOT_CONFIRMED =
  "user:purge: the purge of that account was not confirmed; type the address to confirm or pass --yes for non-interactive use.";

function readLine(): string | null {
  const buffer = Buffer.alloc(1024);
  const chunks: Buffer[] = [];
  for (;;) {
    let read = 0;
    try {
      read = readSync(0, buffer, 0, buffer.length, null);
    } catch {
      break;
    }
    if (read <= 0) break;
    const chunk = buffer.subarray(0, read);
    chunks.push(Buffer.from(chunk));
    if (chunk.includes(10)) break;
  }
  const [line] = Buffer.concat(chunks).toString("utf8").split("\n");
  return line === undefined || line.trim() === "" ? null : line.trim();
}

function confirmedAtPrompt(email: string): boolean {
  process.stderr.write(`user:purge: type ${email} to confirm the purge:\n`);
  const answer = readLine();
  return answer !== null && canonicalizeEmail(answer) === email;
}

async function run(argv: string[]): Promise<number> {
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  const parsed = parsePurgeArguments(argv, WORDING);
  if (!parsed.ok) return renderLegacy(parsed.outcome);
  const outcome = await withAccounts(process.env, WORDING.prefix, (deps) =>
    executePurge({
      deps,
      input: parsed.input,
      wording: WORDING,
      confirm: async () => confirmedAtPrompt(parsed.input.email),
      notConfirmed: fail(EXIT.notConfirmed, "not_confirmed", NOT_CONFIRMED),
    }),
  );
  return renderLegacy(outcome);
}

process.exitCode = await run(process.argv.slice(2));
