import { canonicalizeEmail } from "../../invites/token.ts";
import { runWithAccounts } from "../accounts/context.ts";
import { executeInvite } from "../accounts/invite.ts";
import { executeLifecycle } from "../accounts/lifecycle.ts";
import { parseEmailArgument, parsePurgeArguments } from "../accounts/parse.ts";
import { executePurge } from "../accounts/purge.ts";
import { executeResetPassword } from "../accounts/reset-password.ts";
import { artiWording } from "../accounts/wording.ts";
import type { CommandContext, CommandDef } from "../core/command.ts";
import { confirm, notConfirmedOutcome } from "../core/confirm.ts";
import type { Outcome } from "../core/outcome.ts";

const INVITE_WORDING = artiWording("user invite", "user invite EMAIL");
const RESET_WORDING = artiWording("user reset-password", "user reset-password EMAIL");
const DEACTIVATE_WORDING = artiWording("user deactivate", "user deactivate EMAIL");
const ACTIVATE_WORDING = artiWording("user activate", "user activate EMAIL");
const PURGE_WORDING = artiWording("user purge", "user purge EMAIL (--reassign-to EMAIL | --delete-content) [--yes]");

const INVITE_HELP = `Print one single-use registration URL for EMAIL. The link expires in 24 hours.
An existing account is refused: this command never resets a password.`;

const RESET_HELP = `Print one single-use password reset URL for an existing account. The link expires in 1 hour.
An unknown account is refused: this command never creates accounts and never changes a password.`;

const DEACTIVATE_HELP = `Cut the access of the account that holds EMAIL, exactly as the users directory does: the
account is marked deactivated, its sessions are deleted, the tokens issued to it are revoked
and the public links of its artifacts are revoked, all in one transaction.
Nothing is deleted. The artifacts, revisions, comments and share grants keep their rows.
An unknown address and an account that is already deactivated are refused with nothing changed.
The account is brought back with arti user activate.`;

const ACTIVATE_HELP = `Bring back the account that holds EMAIL after a deactivation, exactly as the users directory
does: the account is marked active again and can sign in with the methods the instance allows.
The sessions that ended stay ended and the public links that were revoked stay revoked; the
account signs in again, and a link that is still needed has to be published again.
An unknown address and an account that is already active are refused with nothing changed.`;

const PURGE_HELP = `Delete the account of EMAIL together with its identities, sessions, issued tokens, pending
invitation and reset links, and its share grants.
Pass --reassign-to EMAIL to give the artifacts, revisions, comments and public links of that
account to another existing account, so the people they were shared with keep opening them.
Pass --delete-content to delete those artifacts, revisions, comments and public links instead.
The purge asks for the address to be typed again unless --yes is passed. It is never available
from the interface.`;

async function runInvite(context: CommandContext, words: string[]): Promise<Outcome> {
  const parsed = parseEmailArgument(words, INVITE_WORDING);
  if (!parsed.ok) return parsed.outcome;
  return runWithAccounts(context, INVITE_WORDING.prefix, (deps) => executeInvite(deps, parsed.input, INVITE_WORDING));
}

async function runResetPassword(context: CommandContext, words: string[]): Promise<Outcome> {
  const parsed = parseEmailArgument(words, RESET_WORDING);
  if (!parsed.ok) return parsed.outcome;
  return runWithAccounts(context, RESET_WORDING.prefix, (deps) =>
    executeResetPassword(deps, parsed.input, RESET_WORDING),
  );
}

async function runDeactivate(context: CommandContext, words: string[]): Promise<Outcome> {
  const parsed = parseEmailArgument(words, DEACTIVATE_WORDING);
  if (!parsed.ok) return parsed.outcome;
  return runWithAccounts(context, DEACTIVATE_WORDING.prefix, (deps) =>
    executeLifecycle(deps, { email: parsed.input.email, action: "deactivate" }, DEACTIVATE_WORDING),
  );
}

async function runActivate(context: CommandContext, words: string[]): Promise<Outcome> {
  const parsed = parseEmailArgument(words, ACTIVATE_WORDING);
  if (!parsed.ok) return parsed.outcome;
  return runWithAccounts(context, ACTIVATE_WORDING.prefix, (deps) =>
    executeLifecycle(deps, { email: parsed.input.email, action: "activate" }, ACTIVATE_WORDING),
  );
}

async function runPurge(context: CommandContext, words: string[]): Promise<Outcome> {
  const parsed = parsePurgeArguments(words, PURGE_WORDING);
  if (!parsed.ok) return parsed.outcome;
  const email = parsed.input.email;
  return runWithAccounts(context, PURGE_WORDING.prefix, (deps) =>
    executePurge({
      deps,
      input: parsed.input,
      wording: PURGE_WORDING,
      confirm: () =>
        confirm(context.io, {
          prefix: PURGE_WORDING.prefix,
          expected: email,
          action: `the purge of ${email}`,
          yes: false,
          normalize: canonicalizeEmail,
        }),
      notConfirmed: notConfirmedOutcome(PURGE_WORDING.prefix, email, `the purge of ${email}`),
    }),
  );
}

export const userCommands: CommandDef[] = [
  {
    path: ["user", "invite"],
    usage: "user invite EMAIL",
    help: INVITE_HELP,
    targets: ["direct", "compose"],
    forward: true,
    run: runInvite,
  },
  {
    path: ["user", "reset-password"],
    usage: "user reset-password EMAIL",
    help: RESET_HELP,
    targets: ["direct", "compose"],
    forward: true,
    run: runResetPassword,
  },
  {
    path: ["user", "deactivate"],
    usage: "user deactivate EMAIL",
    help: DEACTIVATE_HELP,
    targets: ["direct", "compose"],
    forward: true,
    run: runDeactivate,
  },
  {
    path: ["user", "activate"],
    usage: "user activate EMAIL",
    help: ACTIVATE_HELP,
    targets: ["direct", "compose"],
    forward: true,
    run: runActivate,
  },
  {
    path: ["user", "purge"],
    usage: "user purge EMAIL (--reassign-to EMAIL | --delete-content) [--yes]",
    help: PURGE_HELP,
    targets: ["direct", "compose"],
    forward: true,
    run: runPurge,
  },
];
