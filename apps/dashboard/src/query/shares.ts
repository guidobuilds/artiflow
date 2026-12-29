import type { QueryClient } from "@tanstack/react-query";

import type { ManageResult } from "../lib/auth-client.ts";
import { queryKeys } from "./keys.ts";

export type ShareRows<T> =
  { kind: "loading" } | { kind: "ready"; rows: T[] } | { kind: "error"; detail: string; code: string };

export function shareRows<T>(result: ManageResult<T[]> | undefined): ShareRows<T> {
  if (result === undefined) return { kind: "loading" };
  return result.ok ? { kind: "ready", rows: result.value } : { kind: "error", detail: result.error, code: result.code };
}

export function invalidateShareList(client: QueryClient, artifactId: string): Promise<void> {
  return client.invalidateQueries({ queryKey: queryKeys.artifact.shares(artifactId) });
}

export function invalidateLinkList(client: QueryClient, artifactId: string): Promise<void> {
  return client.invalidateQueries({ queryKey: queryKeys.artifact.links(artifactId) });
}
