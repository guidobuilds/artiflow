import { parseCommandArgs, usageFailure } from "../core/args.ts";
import { apiContainerId } from "../core/compose.ts";
import type { CommandContext, CommandDef } from "../core/command.ts";
import { ok, type Outcome } from "../core/outcome.ts";
import type { Runner } from "../core/runner.ts";
import type { ComposeTarget } from "../core/target.ts";

declare const ARTI_BUILD_VERSION: string | undefined;

const USAGE = "version";
const HELP = `Print the arti CLI version. With a compose target it also prints the release set in the
env file and the version label of the running api container.`;

function cliVersion(env: Record<string, string | undefined>): string {
  const embedded = typeof ARTI_BUILD_VERSION === "undefined" ? undefined : ARTI_BUILD_VERSION;
  const trimmed = embedded?.trim();
  if (trimmed !== undefined && trimmed !== "") return trimmed;
  const fromEnv = env.ARTIFLOW_BUILD_VERSION?.trim();
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
  return "dev";
}

async function apiVersion(target: ComposeTarget, runner: Runner): Promise<string> {
  const id = await apiContainerId(target, runner);
  if (id === null) return "not running";
  const inspected = await runner.run(
    "docker",
    ["inspect", "--format", '{{index .Config.Labels "org.opencontainers.image.version"}}', id],
    { stdio: "capture", cwd: target.projectDirectory },
  );
  const label = inspected.stdout.trim();
  if (inspected.code !== 0 || label === "" || label === "<no value>") return "not running";
  return label;
}

async function runVersion(context: CommandContext, words: string[]): Promise<Outcome> {
  const parsed = parseCommandArgs(words, {});
  if (!parsed.ok) return usageFailure(USAGE);
  const cli = cliVersion(context.io.env);
  if (context.target.kind === "direct") {
    return ok({ cli }, [`arti ${cli}`]);
  }
  const release = context.target.env.ARTIFLOW_VERSION?.trim();
  const releaseLine = release === undefined || release === "" ? "unset" : release;
  const api = await apiVersion(context.target, context.runner);
  return ok({ cli, release: releaseLine, api }, [`arti ${cli}`, `release ${releaseLine}`, `api ${api}`]);
}

export const versionCommands: CommandDef[] = [
  {
    path: ["version"],
    usage: USAGE,
    help: HELP,
    targets: ["direct", "compose"],
    forward: false,
    run: runVersion,
  },
];
