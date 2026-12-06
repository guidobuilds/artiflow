import { EXIT } from "./exit-codes.ts";
import type { Io } from "./io.ts";
import { fail, type Outcome } from "./outcome.ts";

export type ConfirmInput = {
  prefix: string;
  expected: string;
  action: string;
  yes: boolean;
  normalize?: (value: string) => string;
};

export async function confirm(io: Io, input: ConfirmInput): Promise<boolean> {
  if (input.yes) return true;
  io.stderr(`${input.prefix}: type ${input.expected} to confirm ${input.action}:`);
  const answer = await io.readLine();
  if (answer === null) return false;
  const candidate = input.normalize === undefined ? answer.trim() : input.normalize(answer.trim());
  return candidate === input.expected;
}

export function notConfirmedOutcome(prefix: string, expected: string, action: string): Outcome {
  return fail(
    EXIT.notConfirmed,
    "not_confirmed",
    `${prefix}: ${action} was not confirmed; type ${expected} to confirm or pass --yes for non-interactive use.`,
  );
}
