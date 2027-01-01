import type { Context } from "hono";
import { getCookie } from "hono/cookie";

import type { EmbedSessionRecord, EmbedSessions } from "../application/embed-sessions.ts";

export const EMBED_SESSION_COOKIE = "artiflow_embed";

export async function embedSession(
  c: Context,
  sessions?: Pick<EmbedSessions, "resolve">,
): Promise<EmbedSessionRecord | null> {
  const token = getCookie(c, EMBED_SESSION_COOKIE);
  if (token === undefined || token === "" || sessions === undefined) return null;
  return sessions.resolve(token);
}
