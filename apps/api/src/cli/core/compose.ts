import { EXIT } from "./exit-codes.ts";
import type { Io } from "./io.ts";
import type { Runner } from "./runner.ts";
import type { ComposeTarget } from "./target.ts";

const HOST_ONLY_OPTIONS = new Set(["--target", "--env-file", "--compose-file", "--project-directory"]);

const DOCKER_MISSING = "arti: docker is not available on this host.";
const API_WITHOUT_ARTI = "arti: the api image has no arti command; deploy a release that ships it.";

export function composeBaseArgs(target: ComposeTarget): string[] {
  const files = target.composeFiles.flatMap((file) => ["-f", file]);
  return ["compose", "--project-directory", target.projectDirectory, "--env-file", target.envFile, ...files];
}

export function forwardedArgv(argv: string[]): string[] {
  const kept: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? "";
    if (token === "--") {
      kept.push(...argv.slice(index));
      break;
    }
    const equals = token.startsWith("--") ? token.indexOf("=") : -1;
    const name = equals === -1 ? token : token.slice(0, equals);
    if (HOST_ONLY_OPTIONS.has(name)) {
      if (equals === -1) index += 1;
      continue;
    }
    kept.push(token);
  }
  return kept;
}

function childEnv(target: ComposeTarget, io: Io): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [name, value] of Object.entries(io.env)) {
    if (value !== undefined) merged[name] = value;
  }
  for (const [name, value] of Object.entries(target.env)) {
    if (value !== undefined) merged[name] = value;
  }
  return merged;
}

export async function apiContainerId(target: ComposeTarget, runner: Runner): Promise<string | null> {
  const result = await runner.run("docker", [...composeBaseArgs(target), "ps", "-q", "api"], {
    stdio: "capture",
    cwd: target.projectDirectory,
  });
  if (result.code !== 0) return null;
  const id = result.stdout.trim().split("\n")[0]?.trim() ?? "";
  return id === "" ? null : id;
}

export async function apiIsRunning(target: ComposeTarget, runner: Runner): Promise<boolean> {
  return (await apiContainerId(target, runner)) !== null;
}

export async function forwardToApi(target: ComposeTarget, runner: Runner, argv: string[], io: Io): Promise<number> {
  const base = composeBaseArgs(target);
  const env = childEnv(target, io);
  const options = { stdio: "capture" as const, cwd: target.projectDirectory, env };
  const id = await runner.run("docker", [...base, "ps", "-q", "api"], options);
  if (id.code === 127) {
    io.stderr(DOCKER_MISSING);
    return EXIT.unavailable;
  }
  const running = id.code === 0 && id.stdout.trim() !== "";
  const mode = running ? ["exec", "-T", "api"] : ["run", "--rm", "--no-deps", "-T", "api"];
  const result = await runner.run("docker", [...base, ...mode, "arti", ...forwardedArgv(argv)], {
    stdio: "inherit",
    cwd: target.projectDirectory,
    env,
  });
  if (result.code === 127) {
    io.stderr(API_WITHOUT_ARTI);
    return EXIT.unavailable;
  }
  return result.code;
}
