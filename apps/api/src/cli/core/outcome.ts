import { EXIT, type NonZeroExit } from "./exit-codes.ts";
import type { Io } from "./io.ts";

export type Success = { kind: "ok"; result: Record<string, unknown>; lines: string[]; notes?: string[] };

export type Failure = {
  kind: "failed";
  exit: NonZeroExit;
  code: string;
  message: string;
  details?: Record<string, unknown>;
};

export type Outcome = Success | Failure;

export function ok(result: Record<string, unknown>, lines: string[], notes: string[] = []): Outcome {
  return { kind: "ok", result, lines, ...(notes.length === 0 ? {} : { notes }) };
}

export function fail(exit: NonZeroExit, code: string, message: string, details?: Record<string, unknown>): Outcome {
  return { kind: "failed", exit, code, message, ...(details === undefined ? {} : { details }) };
}

export type RenderContext = { json: boolean; command: string };

export function render(outcome: Outcome, context: RenderContext, io: Io): number {
  if (outcome.kind === "ok") for (const note of outcome.notes ?? []) io.stderr(note);
  if (context.json) {
    if (outcome.kind === "ok") {
      io.stdout(JSON.stringify({ ok: true, command: context.command, result: outcome.result }));
      return EXIT.ok;
    }
    io.stdout(
      JSON.stringify({
        ok: false,
        command: context.command,
        exitCode: outcome.exit,
        error: {
          code: outcome.code,
          message: outcome.message,
          ...(outcome.details === undefined ? {} : { details: outcome.details }),
        },
      }),
    );
    return outcome.exit;
  }
  if (outcome.kind === "ok") {
    for (const line of outcome.lines) io.stdout(line);
    return EXIT.ok;
  }
  io.stderr(outcome.message);
  return outcome.exit;
}
