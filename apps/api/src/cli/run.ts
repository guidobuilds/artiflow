import { existsSync } from "node:fs";

import type { AccountsDeps } from "./accounts/types.ts";
import { COMMANDS } from "./commands/index.ts";
import { parseGlobalArgs, type GlobalOptions } from "./core/args.ts";
import type { CommandDef } from "./core/command.ts";
import { forwardToApi } from "./core/compose.ts";
import { EXIT } from "./core/exit-codes.ts";
import type { Io } from "./core/io.ts";
import { fail, render, type Outcome } from "./core/outcome.ts";
import type { Runner } from "./core/runner.ts";
import { resolveTarget, type ComposeTarget } from "./core/target.ts";

export type ArtiDeps = { io: Io; runner: Runner; accounts?: AccountsDeps };

const GLOBAL_USAGE = "usage: arti [global options] <command> [arguments]";

function commandList(): string[] {
  return [
    GLOBAL_USAGE,
    "",
    "Commands:",
    ...COMMANDS.map((command) => `  arti ${command.usage}`),
    "  arti help [command]",
  ];
}

function commandName(command: CommandDef): string {
  return command.path.join(" ");
}

function findCommand(words: string[]): { command: CommandDef; rest: string[] } | null {
  let found: { command: CommandDef; rest: string[] } | null = null;
  for (const command of COMMANDS) {
    if (words.length < command.path.length) continue;
    if (!command.path.every((part, index) => words[index] === part)) continue;
    if (found === null || command.path.length > found.command.path.length) {
      found = { command, rest: words.slice(command.path.length) };
    }
  }
  return found;
}

function unknownCommand(words: string[], json: boolean, io: Io): number {
  const rendered = words.length === 0 ? "" : `"${words.join(" ")}"`;
  const message = `arti: unknown command ${rendered}; run arti --help.`;
  return render(fail(EXIT.usage, "usage", message), { json, command: words.join(" ") }, io);
}

function printHelp(io: Io, lines: string[], toStderr: boolean): void {
  for (const line of lines) {
    if (toStderr) io.stderr(line);
    else io.stdout(line);
  }
}

function commandHelp(command: CommandDef): string[] {
  return [`usage: arti ${command.usage}`, command.help];
}

function targetMismatch(command: CommandDef): Outcome {
  const needed = command.targets.length === 1 ? command.targets[0] : command.targets.join(" or ");
  const hint = command.targets.includes("compose") ? "run it with --target compose." : "run it with --target direct.";
  return fail(EXIT.config, "config", `arti ${commandName(command)}: this command needs a ${needed} target; ${hint}`);
}

function missingForwardFiles(target: ComposeTarget, command: CommandDef): Outcome | null {
  if (!existsSync(target.envFile)) {
    return fail(EXIT.config, "config", `arti ${commandName(command)}: the env file ${target.envFile} does not exist.`);
  }
  for (const file of target.composeFiles) {
    if (!existsSync(file)) {
      return fail(EXIT.config, "config", `arti ${commandName(command)}: the compose file ${file} does not exist.`);
    }
  }
  return null;
}

async function audited<T>(json: boolean, fn: () => Promise<T>): Promise<T> {
  if (!json) return fn();
  const { withAuditOnStderr } = await import("../logging/admin-events.ts");
  return withAuditOnStderr(fn);
}

async function forward(
  command: CommandDef,
  target: ComposeTarget,
  argv: string[],
  deps: ArtiDeps,
  options: GlobalOptions,
): Promise<number> {
  const missing = missingForwardFiles(target, command);
  if (missing !== null) return render(missing, { json: options.json, command: commandName(command) }, deps.io);
  return audited(options.json, () => forwardToApi(target, deps.runner, argv, deps.io));
}

export async function runArti(argv: string[], deps: ArtiDeps): Promise<number> {
  const { io } = deps;
  const parsed = parseGlobalArgs(argv);
  if (!parsed.ok) {
    return render(fail(EXIT.usage, "usage", parsed.message), { json: parsed.options.json, command: "" }, io);
  }
  const options = parsed.options;
  const words = parsed.words;

  if (options.help) {
    if (words.length === 0) {
      printHelp(io, commandList(), false);
      return EXIT.ok;
    }
    const helpWords = words[0] === "help" ? words.slice(1) : words;
    if (helpWords.length === 0) {
      printHelp(io, commandList(), false);
      return EXIT.ok;
    }
    const found = findCommand(helpWords);
    if (found === null) return unknownCommand(helpWords, options.json, io);
    printHelp(io, commandHelp(found.command), false);
    return EXIT.ok;
  }

  if (words.length === 0) {
    printHelp(io, commandList(), true);
    return EXIT.usage;
  }

  if (words[0] === "help") {
    const helpWords = words.slice(1);
    if (helpWords.length === 0) {
      printHelp(io, commandList(), false);
      return EXIT.ok;
    }
    const found = findCommand(helpWords);
    if (found === null) return unknownCommand(helpWords, options.json, io);
    printHelp(io, commandHelp(found.command), false);
    return EXIT.ok;
  }

  const found = findCommand(words);
  if (found === null) return unknownCommand(words, options.json, io);
  const { command, rest } = found;
  const name = commandName(command);

  const target = resolveTarget({ options, env: io.env, cwd: io.cwd });
  if (target.kind === "failed") {
    return render(fail(target.exit, target.code, target.message), { json: options.json, command: name }, io);
  }

  if (!command.targets.includes(target.kind)) {
    return render(targetMismatch(command), { json: options.json, command: name }, io);
  }

  if (target.kind === "compose" && command.forward) {
    return forward(command, target, argv, deps, options);
  }

  const context = {
    io,
    runner: deps.runner,
    target,
    json: options.json,
    ...(deps.accounts === undefined ? {} : { accounts: deps.accounts }),
  };
  const invoke = async (): Promise<Outcome> => command.run(context, rest);
  const outcome = await audited(options.json, invoke);
  return render(outcome, { json: options.json, command: name }, io);
}
