import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

import type { GlobalOptions } from "./args.ts";
import { readEnvFile } from "./env-file.ts";
import { EXIT } from "./exit-codes.ts";

export type DirectTarget = {
  kind: "direct";
  env: Record<string, string | undefined>;
  envFile?: string;
  cwd: string;
};

export type ComposeTarget = {
  kind: "compose";
  envFile: string;
  composeFiles: string[];
  projectDirectory: string;
  checkout: boolean;
  backupDirectory?: string;
  env: Record<string, string | undefined>;
  cwd: string;
};

export type Target = DirectTarget | ComposeTarget;

export type TargetFailure = { kind: "failed"; exit: typeof EXIT.config; code: string; message: string };

export type TargetResult = Target | TargetFailure;

type StackFile = {
  envFile?: string;
  composeFiles?: string[];
  projectDirectory?: string;
  checkout?: boolean;
  backupDirectory?: string;
};

export type TargetInput = {
  options: GlobalOptions;
  env: Record<string, string | undefined>;
  cwd: string;
};

function configFailure(message: string): TargetFailure {
  return { kind: "failed", exit: EXIT.config, code: "config", message };
}

function readText(env: Record<string, string | undefined>, name: string): string | null {
  const value = env[name]?.trim();
  return value === undefined || value === "" ? null : value;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function readStackFile(path: string): StackFile | TargetFailure | null {
  if (!isFile(path)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return configFailure(`arti: ${path} is not valid JSON.`);
  }
  if (typeof parsed !== "object" || parsed === null) return configFailure(`arti: ${path} must hold a JSON object.`);
  const record = parsed as Record<string, unknown>;
  const stack: StackFile = {};
  if (record.envFile !== undefined) {
    if (typeof record.envFile !== "string") return configFailure(`arti: ${path} field envFile must be a string.`);
    stack.envFile = record.envFile;
  }
  if (record.composeFiles !== undefined) {
    const files = record.composeFiles;
    if (!Array.isArray(files) || files.some((file) => typeof file !== "string")) {
      return configFailure(`arti: ${path} field composeFiles must be an array of strings.`);
    }
    stack.composeFiles = files as string[];
  }
  if (record.projectDirectory !== undefined) {
    if (typeof record.projectDirectory !== "string") {
      return configFailure(`arti: ${path} field projectDirectory must be a string.`);
    }
    stack.projectDirectory = record.projectDirectory;
  }
  if (record.checkout !== undefined) {
    if (typeof record.checkout !== "boolean") return configFailure(`arti: ${path} field checkout must be a boolean.`);
    stack.checkout = record.checkout;
  }
  if (record.backupDirectory !== undefined) {
    if (typeof record.backupDirectory !== "string") {
      return configFailure(`arti: ${path} field backupDirectory must be a string.`);
    }
    stack.backupDirectory = record.backupDirectory;
  }
  return stack;
}

function absolute(base: string, path: string): string {
  return isAbsolute(path) ? path : resolve(base, path);
}

function splitComposeFiles(value: string): string[] {
  return value
    .split(":")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

export function resolveTarget(input: TargetInput): TargetResult {
  const { options, env, cwd } = input;
  const stackPath = join(cwd, "arti.json");
  const stack = readStackFile(stackPath);
  if (stack !== null && "kind" in stack) return stack;
  const stackBase = stack === null ? cwd : dirname(stackPath);

  const stackEnvFile = stack?.envFile === undefined ? undefined : absolute(stackBase, stack.envFile);
  const optionComposeFiles = options.composeFiles.map((file) => absolute(cwd, file));
  const envComposeFiles =
    readText(env, "ARTI_COMPOSE_FILE") === null
      ? []
      : splitComposeFiles(readText(env, "ARTI_COMPOSE_FILE") ?? "").map((file) => absolute(cwd, file));
  const stackComposeFiles = (stack?.composeFiles ?? []).map((file) => absolute(stackBase, file));
  const prodCompose = join(cwd, "docker-compose.prod.yml");
  const prodEnv = join(cwd, ".env.prod");

  const requested = options.target ?? readText(env, "ARTI_TARGET") ?? undefined;
  if (requested !== undefined && requested !== "direct" && requested !== "compose") {
    return configFailure(`arti: the target must be direct or compose (got "${requested}").`);
  }

  const namedComposeFiles =
    optionComposeFiles.length > 0 ? optionComposeFiles : envComposeFiles.length > 0 ? envComposeFiles : [];
  const kind: "direct" | "compose" =
    requested === "direct" || requested === "compose"
      ? requested
      : namedComposeFiles.length > 0 || stack !== null || (isFile(prodCompose) && isFile(prodEnv))
        ? "compose"
        : "direct";

  const directEnvFile = (() => {
    if (options.envFile !== undefined) return absolute(cwd, options.envFile);
    const fromEnv = readText(env, "ARTI_ENV_FILE");
    if (fromEnv !== null) return absolute(cwd, fromEnv);
    return stackEnvFile;
  })();

  const composeEnvFile = (() => {
    if (options.envFile !== undefined) return absolute(cwd, options.envFile);
    const fromEnv = readText(env, "ARTI_ENV_FILE") ?? readText(env, "ARTIFLOW_PROD_ENV_FILE");
    if (fromEnv !== null) return absolute(cwd, fromEnv);
    return stackEnvFile;
  })();

  if (kind === "direct") {
    const fallback = join(cwd, ".env.local");
    const envFile = directEnvFile ?? (existsSync(fallback) ? fallback : undefined);
    if (envFile !== undefined && directEnvFile !== undefined && !isFile(envFile)) {
      return configFailure(`arti: the env file ${envFile} does not exist.`);
    }
    if (envFile === undefined) {
      return { kind: "direct", env: { ...env }, cwd };
    }
    return { kind: "direct", env: { ...readEnvFile(envFile), ...env }, envFile, cwd };
  }

  const envFile = composeEnvFile ?? join(cwd, ".env.prod");
  if (composeEnvFile !== undefined && !isFile(envFile)) {
    return configFailure(`arti: the env file ${envFile} does not exist.`);
  }

  const composeFiles =
    namedComposeFiles.length > 0 ? namedComposeFiles : stackComposeFiles.length > 0 ? stackComposeFiles : [prodCompose];
  const projectDirectory =
    options.projectDirectory === undefined
      ? stack?.projectDirectory === undefined
        ? cwd
        : absolute(stackBase, stack.projectDirectory)
      : absolute(cwd, options.projectDirectory);
  const backupDirectory = stack?.backupDirectory === undefined ? undefined : absolute(stackBase, stack.backupDirectory);

  return {
    kind: "compose",
    envFile,
    composeFiles,
    projectDirectory,
    checkout: stack?.checkout === true,
    ...(backupDirectory === undefined ? {} : { backupDirectory }),
    env: isFile(envFile) ? readEnvFile(envFile) : {},
    cwd,
  };
}
