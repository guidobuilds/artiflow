import { readFileSync } from "node:fs";

function stripQuotes(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' || first === "'") && last === first) return value.slice(1, -1);
  }
  return value;
}

export function parseEnvFile(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const body = line.startsWith("export ") ? line.slice("export ".length).trim() : line;
    const equals = body.indexOf("=");
    if (equals === -1) continue;
    const key = body.slice(0, equals).trim();
    if (key === "") continue;
    values[key] = stripQuotes(body.slice(equals + 1).trim());
  }
  return values;
}

export function readEnvFile(path: string): Record<string, string> {
  return parseEnvFile(readFileSync(path, "utf8"));
}

export function describeDatabaseUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "unknown";
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") return "unknown";
  if (parsed.hostname === "") return "unknown";
  const database = parsed.pathname.replace(/^\//, "");
  if (database === "") return "unknown";
  let name: string;
  try {
    name = decodeURIComponent(database);
  } catch {
    name = database;
  }
  const port = parsed.port === "" ? "5432" : parsed.port;
  return `${parsed.hostname}:${port}/${name}`;
}
