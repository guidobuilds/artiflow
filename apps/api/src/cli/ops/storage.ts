import { isAbsolute } from "node:path";

export type StorageDriver = { driver: "local"; root: string } | { driver: "s3" };

export type StorageDriverResult = StorageDriver | { error: string };

const S3_VALUES = [
  "ARTIFLOW_S3_ENDPOINT",
  "ARTIFLOW_S3_BUCKET",
  "ARTIFLOW_S3_ACCESS_KEY_ID",
  "ARTIFLOW_S3_SECRET_ACCESS_KEY",
];

function read(env: Record<string, string | undefined>, name: string): string | null {
  const value = env[name]?.trim();
  return value === undefined || value === "" ? null : value;
}

export function resolveStorageDriver(env: Record<string, string | undefined>): StorageDriverResult {
  const explicit = read(env, "ARTIFLOW_STORAGE_DRIVER");
  let driver: "local" | "s3";
  if (explicit !== null) {
    if (explicit !== "local" && explicit !== "s3") {
      return { error: "ARTIFLOW_STORAGE_DRIVER must be s3 or local." };
    }
    driver = explicit;
  } else if (S3_VALUES.every((name) => read(env, name) !== null)) {
    driver = "s3";
  } else if (read(env, "ARTIFLOW_STORAGE_LOCAL_ROOT") !== null) {
    driver = "local";
  } else {
    driver = "s3";
  }
  if (driver === "s3") return { driver: "s3" };
  const root = read(env, "ARTIFLOW_STORAGE_LOCAL_ROOT") ?? "";
  if (!isAbsolute(root)) return { error: "ARTIFLOW_STORAGE_LOCAL_ROOT must be an absolute path." };
  return { driver: "local", root };
}
