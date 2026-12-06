import { composeBaseArgs } from "../core/compose.ts";
import { EXIT } from "../core/exit-codes.ts";
import { fail, type Outcome } from "../core/outcome.ts";
import type { Runner } from "../core/runner.ts";
import type { ComposeTarget } from "../core/target.ts";
import { dockerUnavailable, inspectContainer, inspectRunning, stepFailure, type ContainerInspect } from "./docker.ts";

export const SERVER_VERSION_SCRIPT = [
  'import { Client } from "pg";',
  "const client = new Client({ connectionString: process.env.DATABASE_URL });",
  "await client.connect();",
  'const result = await client.query("show server_version_num");',
  "console.log(result.rows[0].server_version_num);",
  "await client.end();",
].join("\n");

export function parseServerMajor(stdout: string): number | null {
  const matches = stdout.match(/\d+/g);
  if (matches === null || matches.length === 0) return null;
  const version = Number(matches[matches.length - 1]);
  if (!Number.isInteger(version) || version <= 0) return null;
  const major = Math.floor(version / 10000);
  return major > 0 ? major : null;
}

export type ClientImageOptions = { pgImage?: string; whenStopped: string };

export async function resolveClientImage(
  prefix: string,
  target: ComposeTarget,
  runner: Runner,
  id: string,
  inspect: ContainerInspect | null,
  options: ClientImageOptions,
): Promise<{ image: string } | { failure: Outcome }> {
  const override = options.pgImage?.trim();
  if (override !== undefined && override !== "") return { image: override };
  if (!inspectRunning(inspect)) {
    return { failure: fail(EXIT.config, "config", `${prefix}: ${options.whenStopped}`) };
  }
  const result = await runner.run(
    "docker",
    [...composeBaseArgs(target), "exec", "-T", "api", "bun", "-e", SERVER_VERSION_SCRIPT],
    { stdio: "capture", cwd: target.projectDirectory },
  );
  if (result.code === 127) return { failure: dockerUnavailable(prefix) };
  if (result.code !== 0) return { failure: stepFailure(prefix, "server version", result.code) };
  const major = parseServerMajor(result.stdout);
  if (major === null) {
    return {
      failure: fail(
        EXIT.stepFailed,
        "step_failed",
        `${prefix}: could not read the database server version from the api container.`,
      ),
    };
  }
  return { image: `postgres:${major}-alpine` };
}

const QUERY_VARIABLES: Record<string, string> = {
  sslmode: "PGSSLMODE",
  sslrootcert: "PGSSLROOTCERT",
  sslcert: "PGSSLCERT",
  sslkey: "PGSSLKEY",
  sslcrl: "PGSSLCRL",
  application_name: "PGAPPNAME",
  connect_timeout: "PGCONNECT_TIMEOUT",
  options: "PGOPTIONS",
  target_session_attrs: "PGTARGETSESSIONATTRS",
  channel_binding: "PGCHANNELBINDING",
  gssencmode: "PGGSSENCMODE",
};

export type LibpqEnvResult = { env: Record<string, string> } | { failure: Outcome };

function decodeComponent(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

export function libpqEnv(url: string, prefix: string): LibpqEnvResult {
  const invalid = (): LibpqEnvResult => ({
    failure: fail(EXIT.config, "config", `${prefix}: DATABASE_URL is not a valid postgres URL.`),
  });
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return invalid();
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") return invalid();
  const host = decodeComponent(parsed.hostname);
  const database = decodeComponent(parsed.pathname.replace(/^\//, ""));
  const user = decodeComponent(parsed.username);
  const password = decodeComponent(parsed.password);
  if (host === null || database === null || user === null || password === null) return invalid();
  if (host === "" || database === "") return invalid();
  const env: Record<string, string> = { PGHOST: host, PGPORT: parsed.port === "" ? "5432" : parsed.port };
  if (parsed.username !== "") env.PGUSER = user;
  if (parsed.password !== "") env.PGPASSWORD = password;
  env.PGDATABASE = database;
  for (const [name, value] of parsed.searchParams) {
    const variable = QUERY_VARIABLES[name];
    if (variable === undefined) {
      return {
        failure: fail(EXIT.config, "config", `${prefix}: DATABASE_URL has an unsupported query parameter "${name}".`),
      };
    }
    env[variable] = value;
  }
  return { env };
}

export function pgContainerArgs(
  network: string,
  apiId: string,
  image: string,
  envNames: string[],
  command: string[],
  flags: string[] = [],
): string[] {
  return [
    "run",
    "--rm",
    "--network",
    network,
    "--volumes-from",
    `${apiId}:ro`,
    ...envNames.flatMap((name) => ["-e", name]),
    ...flags,
    image,
    ...command,
  ];
}

export async function apiInspect(
  prefix: string,
  target: ComposeTarget,
  runner: Runner,
  id: string,
): Promise<{ inspect: ContainerInspect | null; failure: Outcome | null }> {
  const { inspect, result } = await inspectContainer(target, runner, id);
  if (result.code === 127) return { inspect: null, failure: dockerUnavailable(prefix) };
  if (inspect === null) {
    return {
      inspect: null,
      failure: fail(EXIT.stepFailed, "step_failed", `${prefix}: the api container could not be inspected.`),
    };
  }
  return { inspect, failure: null };
}

export function databaseIdentity(url: string): { name: string; address: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") return null;
  if (parsed.hostname === "") return null;
  const raw = parsed.pathname.replace(/^\//, "");
  if (raw === "") return null;
  let name: string;
  try {
    name = decodeURIComponent(raw);
  } catch {
    name = raw;
  }
  const port = parsed.port === "" ? "5432" : parsed.port;
  return { name, address: `${parsed.hostname}:${port}` };
}
