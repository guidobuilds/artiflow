import { parseCommandArgs, usageFailure } from "../core/args.ts";
import type { CommandContext, CommandDef } from "../core/command.ts";
import { EXIT } from "../core/exit-codes.ts";
import { fail, type Outcome } from "../core/outcome.ts";
import type { ComposeTarget } from "../core/target.ts";
import { createBackup } from "../ops/backup.ts";

const USAGE = "backup [--output DIR] [--storage] [--retain-days N] [--pg-image IMAGE]";
const HELP = `Dump the database with pg_dump in a throwaway postgres client container on the api container's
network, write artiflow-<UTC timestamp>.dump, optionally archive the local storage driver and delete backups
older than --retain-days.`;

const PREFIX = "arti backup";

function retainDaysOf(raw: string | undefined): number | undefined | "invalid" {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) return "invalid";
  return Number(raw);
}

async function runBackup(context: CommandContext, words: string[]): Promise<Outcome> {
  const parsed = parseCommandArgs(words, {
    booleans: ["storage"],
    strings: ["output", "retain-days", "pg-image"],
    maxPositionals: 0,
  });
  if (!parsed.ok) return usageFailure(USAGE);
  const retainDays = retainDaysOf(parsed.args.value("retain-days"));
  if (retainDays === "invalid") {
    return fail(EXIT.usage, "usage", `${PREFIX}: --retain-days must be a non-negative integer.`);
  }
  const output = parsed.args.value("output");
  if (output !== undefined && output.trim() === "") {
    return fail(EXIT.usage, "usage", `${PREFIX}: --output requires a directory.`);
  }
  if (context.target.kind !== "compose") {
    return fail(EXIT.config, "config", `${PREFIX}: this command needs a compose target.`);
  }
  const target: ComposeTarget = context.target;
  const pgImage = parsed.args.value("pg-image");
  return createBackup(context, target, {
    ...(output === undefined ? {} : { output }),
    ...(retainDays === undefined ? {} : { retainDays }),
    ...(pgImage === undefined ? {} : { pgImage }),
    storage: parsed.args.has("storage"),
  });
}

export const backupCommands: CommandDef[] = [
  {
    path: ["backup"],
    usage: USAGE,
    help: HELP,
    targets: ["compose"],
    forward: false,
    run: runBackup,
  },
];
