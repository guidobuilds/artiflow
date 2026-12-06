import { EXIT } from "./exit-codes.ts";
import { fail, type Outcome } from "./outcome.ts";

export type TargetKind = "direct" | "compose";

export type GlobalOptions = {
  json: boolean;
  target?: string;
  envFile?: string;
  composeFiles: string[];
  projectDirectory?: string;
  help: boolean;
};

export type GlobalParse =
  { ok: true; options: GlobalOptions; words: string[] } | { ok: false; options: GlobalOptions; message: string };

const GLOBAL_VALUE_OPTIONS: Record<string, keyof GlobalOptions | "composeFile"> = {
  "--target": "target",
  "--env-file": "envFile",
  "--compose-file": "composeFile",
  "--project-directory": "projectDirectory",
};

function emptyOptions(): GlobalOptions {
  return { json: false, composeFiles: [], help: false };
}

export function parseGlobalArgs(argv: string[]): GlobalParse {
  const options = emptyOptions();
  const words: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? "";
    if (token === "--") {
      words.push(...argv.slice(index + 1));
      break;
    }
    if (token === "--json") {
      options.json = true;
      continue;
    }
    if (token === "--help" || token === "-h") {
      options.help = true;
      continue;
    }

    const equals = token.indexOf("=");
    const name = equals === -1 ? token : token.slice(0, equals);
    const inlineValue = equals === -1 ? undefined : token.slice(equals + 1);
    const destination = GLOBAL_VALUE_OPTIONS[name];
    if (destination !== undefined) {
      let value = inlineValue;
      if (value === undefined) {
        const next = argv[index + 1];
        if (next === undefined) return { ok: false, options, message: `arti: ${name} requires a value.` };
        value = next;
        index += 1;
      }
      if (destination === "composeFile") options.composeFiles.push(value);
      else if (destination === "target") options.target = value;
      else if (destination === "envFile") options.envFile = value;
      else options.projectDirectory = value;
      continue;
    }

    words.push(token);
  }

  return { ok: true, options, words };
}

export type CommandSpec = {
  booleans?: readonly string[];
  strings?: readonly string[];
  repeatable?: readonly string[];
  minPositionals?: number;
  maxPositionals?: number;
};

export type CommandArgs = {
  positionals: string[];
  has(name: string): boolean;
  value(name: string): string | undefined;
  values(name: string): string[];
};

export type CommandParse = { ok: true; args: CommandArgs } | { ok: false; reason: string };

export function parseCommandArgs(words: string[], spec: CommandSpec): CommandParse {
  const booleans = new Set(spec.booleans ?? []);
  const strings = new Set(spec.strings ?? []);
  const repeatable = new Set(spec.repeatable ?? []);
  const flags = new Map<string, string[]>();
  const positionals: string[] = [];
  let optionsEnded = false;

  const record = (name: string, value: string): void => {
    const list = flags.get(name);
    if (list === undefined) flags.set(name, [value]);
    else list.push(value);
  };

  for (let index = 0; index < words.length; index += 1) {
    const token = words[index] ?? "";
    if (optionsEnded) {
      positionals.push(token);
      continue;
    }
    if (token === "--") {
      optionsEnded = true;
      continue;
    }
    if (!token.startsWith("-") || token === "-") {
      positionals.push(token);
      continue;
    }

    const body = token.startsWith("--") ? token.slice(2) : token;
    const equals = body.indexOf("=");
    const name = equals === -1 ? body : body.slice(0, equals);
    const inlineValue = equals === -1 ? undefined : body.slice(equals + 1);

    if (booleans.has(name)) {
      if (inlineValue !== undefined) return { ok: false, reason: `--${name} does not take a value` };
      record(name, "true");
      continue;
    }
    if (strings.has(name) || repeatable.has(name)) {
      let value = inlineValue;
      if (value === undefined) {
        const next = words[index + 1];
        if (next === undefined) return { ok: false, reason: `--${name} requires a value` };
        value = next;
        index += 1;
      }
      if (strings.has(name) && flags.has(name)) return { ok: false, reason: `--${name} was given more than once` };
      record(name, value);
      continue;
    }
    return { ok: false, reason: `unknown option --${name}` };
  }

  const min = spec.minPositionals ?? 0;
  const max = spec.maxPositionals ?? Number.POSITIVE_INFINITY;
  if (positionals.length < min) return { ok: false, reason: "missing argument" };
  if (positionals.length > max) return { ok: false, reason: "too many arguments" };

  return {
    ok: true,
    args: {
      positionals,
      has(name: string): boolean {
        return flags.has(name);
      },
      value(name: string): string | undefined {
        return flags.get(name)?.[0];
      },
      values(name: string): string[] {
        return flags.get(name) ?? [];
      },
    },
  };
}

export function usageFailure(usage: string): Outcome {
  return fail(EXIT.usage, "usage", `usage: arti ${usage}`);
}
