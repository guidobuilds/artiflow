import { parseCommandArgs, usageFailure } from "../core/args.ts";
import type { CommandContext, CommandDef } from "../core/command.ts";
import { describeDatabaseUrl } from "../core/env-file.ts";
import { EXIT } from "../core/exit-codes.ts";
import { fail, ok, type Outcome } from "../core/outcome.ts";

const USAGE = "config validate";
const HELP = `Load the API configuration from the resolved env file or the process environment and report
whether it is valid. Only the database host, port and name and the storage driver are printed.`;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function runValidate(context: CommandContext, words: string[]): Promise<Outcome> {
  const parsed = parseCommandArgs(words, {});
  if (!parsed.ok) return usageFailure(USAGE);
  if (context.target.kind !== "direct") return usageFailure(USAGE);

  const { ConfigError, loadConfig } = await import("../../config.ts");
  try {
    const config = loadConfig(context.target.env);
    const database = describeDatabaseUrl(config.databaseUrl);
    const storage = config.storage.driver;
    return ok({ valid: true, database, storage }, [
      "configuration is valid",
      `database ${database}`,
      `storage ${storage}`,
    ]);
  } catch (error) {
    if (error instanceof ConfigError) {
      return fail(EXIT.config, "config_invalid", `arti config validate: configuration is invalid: ${error.message}`);
    }
    return fail(EXIT.stepFailed, "step_failed", `arti config validate: ${describe(error)}`);
  }
}

export const configCommands: CommandDef[] = [
  {
    path: ["config", "validate"],
    usage: USAGE,
    help: HELP,
    targets: ["direct", "compose"],
    forward: true,
    run: runValidate,
  },
];
