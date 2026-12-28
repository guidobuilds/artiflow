import { useSyncExternalStore } from "react";

export type BuildInfo = { version: string; revision: string };

type BuildState = { kind: "loading" } | { kind: "failed" } | { kind: "ready"; build: BuildInfo };

export const BUILD_VERSION_PATH = "/api/version";
const UNKNOWN_REVISION = "unknown";
const SHORT_REVISION_LENGTH = 7;

let state: BuildState = { kind: "loading" };
let readStarted = false;
const listeners = new Set<() => void>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseBuildInfo(value: unknown): BuildInfo | null {
  if (!isRecord(value)) return null;
  const { version, revision } = value;
  if (typeof version !== "string" || version.trim() === "") return null;
  if (typeof revision !== "string" || revision.trim() === "") return null;
  return { version: version.trim(), revision: revision.trim() };
}

export function buildVersionLabel(build: BuildInfo): string {
  const version = build.version.trim() === "" ? "dev" : build.version.trim();
  const revision = build.revision.trim();
  if (revision === "" || revision === UNKNOWN_REVISION) return `Artiflow ${version}`;
  return `Artiflow ${version} · ${revision.slice(0, SHORT_REVISION_LENGTH)}`;
}

export function buildRevisionTitle(build: BuildInfo): string | undefined {
  const revision = build.revision.trim();
  return revision === "" || revision === UNKNOWN_REVISION ? undefined : revision;
}

async function readBuildInfo(): Promise<BuildState> {
  try {
    const response = await fetch(BUILD_VERSION_PATH, {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (!response.ok) return { kind: "failed" };
    const build = parseBuildInfo(await response.json());
    return build === null ? { kind: "failed" } : { kind: "ready", build };
  } catch {
    return { kind: "failed" };
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!readStarted) {
    readStarted = true;
    void readBuildInfo().then((next) => {
      state = next;
      for (const current of listeners) current();
    });
  }
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): BuildInfo | null {
  return state.kind === "ready" ? state.build : null;
}

export function useBuildVersion(): BuildInfo | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
