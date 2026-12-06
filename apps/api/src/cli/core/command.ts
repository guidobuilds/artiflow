import type { AccountsDeps } from "../accounts/types.ts";
import type { Io } from "./io.ts";
import type { Outcome } from "./outcome.ts";
import type { Runner } from "./runner.ts";
import type { Target, TargetFailure } from "./target.ts";

export type CommandContext = {
  io: Io;
  runner: Runner;
  target: Target;
  json: boolean;
  accounts?: AccountsDeps;
};

export type TargetKind = "direct" | "compose";

export type CommandDef = {
  path: string[];
  usage: string;
  help: string;
  targets: TargetKind[];
  forward: boolean;
  run(context: CommandContext, words: string[]): Promise<Outcome>;
};

export function isTargetFailure(target: Target | TargetFailure): target is TargetFailure {
  return target.kind === "failed";
}
