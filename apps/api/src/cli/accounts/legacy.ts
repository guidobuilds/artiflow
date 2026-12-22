import type { Outcome } from "../core/outcome.ts";

export function renderLegacy(outcome: Outcome): number {
  if (outcome.kind === "ok") {
    for (const note of outcome.notes ?? []) process.stderr.write(`${note}\n`);
    for (const line of outcome.lines) process.stdout.write(`${line}\n`);
    return 0;
  }
  process.stderr.write(`${outcome.message}\n`);
  return 1;
}
