import { composeBaseArgs } from "../core/compose.ts";
import { EXIT } from "../core/exit-codes.ts";
import type { Io } from "../core/io.ts";
import { fail, type Outcome } from "../core/outcome.ts";
import type { Runner, RunOptions, RunResult } from "../core/runner.ts";
import type { ComposeTarget } from "../core/target.ts";

export const DOCKER_MISSING = "docker is not available on this host.";

export type ContainerInspect = {
  Config?: { Image?: string };
  State?: { Status?: string; Running?: boolean; Health?: { Status?: string } };
  NetworkSettings?: { Networks?: Record<string, unknown> };
};

export function dockerUnavailable(prefix: string): Outcome {
  return fail(EXIT.unavailable, "docker_unavailable", `${prefix}: ${DOCKER_MISSING}`);
}

export function stepFailure(prefix: string, step: string, code: number): Outcome {
  return fail(EXIT.stepFailed, "step_failed", `${prefix}: the ${step} step failed (exit ${code}).`);
}

export function processEnv(io: Io): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [name, value] of Object.entries(io.env)) {
    if (value !== undefined) merged[name] = value;
  }
  return merged;
}

export async function docker(runner: Runner, args: string[], options: RunOptions = {}): Promise<RunResult> {
  return runner.run("docker", args, options);
}

export async function findApiContainer(
  target: ComposeTarget,
  runner: Runner,
): Promise<{ id: string | null; result: RunResult }> {
  const result = await docker(runner, [...composeBaseArgs(target), "ps", "-a", "-q", "api"], {
    stdio: "capture",
    cwd: target.projectDirectory,
  });
  const id = result.stdout.trim().split("\n")[0]?.trim() ?? "";
  return { id: id === "" ? null : id, result };
}

export function parseInspect(stdout: string): ContainerInspect | null {
  try {
    const parsed = JSON.parse(stdout) as ContainerInspect[] | ContainerInspect;
    if (Array.isArray(parsed)) return parsed[0] ?? null;
    return parsed;
  } catch {
    return null;
  }
}

export function inspectNetwork(inspect: ContainerInspect | null): string | null {
  const networks = inspect?.NetworkSettings?.Networks;
  if (networks === undefined || networks === null) return null;
  const names = Object.keys(networks);
  return names.length === 0 ? null : (names[0] ?? null);
}

export function inspectImage(inspect: ContainerInspect | null): string | null {
  const image = inspect?.Config?.Image?.trim();
  return image === undefined || image === "" ? null : image;
}

export function inspectRunning(inspect: ContainerInspect | null): boolean {
  if (inspect?.State === undefined) return false;
  return inspect.State.Running === true || inspect.State.Status === "running";
}

export async function inspectContainer(
  target: ComposeTarget,
  runner: Runner,
  id: string,
): Promise<{ inspect: ContainerInspect | null; result: RunResult }> {
  const result = await docker(runner, ["inspect", id], { stdio: "capture", cwd: target.projectDirectory });
  return { inspect: result.code === 0 ? parseInspect(result.stdout) : null, result };
}
