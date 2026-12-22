import type { QueryClient } from "@tanstack/react-query";

import { loginReturnHref, safeInternalPath } from "@artiflow/domain/artifact-access";
import { sessionQueryOptions } from "../query/session.ts";

export const LOGIN_PATH = "/login";

export type LoginTarget = { to: typeof LOGIN_PATH; search: { return: string } };

export function continuationOf(pathname: string, search: string, hash = ""): string {
  return safeInternalPath(`${pathname}${search}${hash}`) ?? "/";
}

export function loginTarget(pathname: string, search: string, hash = ""): LoginTarget {
  return { to: LOGIN_PATH, search: { return: continuationOf(pathname, search, hash) } };
}

export function loginHref(pathname: string, search: string, hash = ""): string {
  return loginReturnHref(continuationOf(pathname, search, hash));
}

export async function signedOutRedirect(
  queryClient: QueryClient,
  pathname: string,
  search: string,
): Promise<LoginTarget | null> {
  const session = await queryClient.ensureQueryData(sessionQueryOptions);
  return session === null ? loginTarget(pathname, search) : null;
}
