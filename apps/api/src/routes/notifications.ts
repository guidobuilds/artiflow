import { Hono, type Context } from "hono";

import type { Database } from "../adapters/postgres/db/client.ts";
import type { createAuth } from "../auth.ts";
import { listDocV2Notifications, markDocV2NotificationsRead } from "../domain/notifications/notifications.ts";
import { cookieMutationGuard, isUuid } from "../http/index.ts";
import { readPrincipal } from "../http/principal.ts";

const MAX_READ_IDS = 200;

type Options = {
  database: Database;
  auth: ReturnType<typeof createAuth>;
  publicOrigin: string;
  principal?: true;
};

export function createNotificationsApp({ database, auth, publicOrigin, principal }: Options): Hono {
  const db = database.db;
  const app = new Hono();
  const userIdOf = async (c: Context): Promise<string | null> => {
    const bearer = principal === true ? readPrincipal(c.req.raw.headers)?.userId : undefined;
    if (bearer !== undefined) return bearer;
    return (await auth.api.getSession({ headers: c.req.raw.headers }))?.user?.id ?? null;
  };
  app.get("/api/notifications", async (c) => {
    const userId = await userIdOf(c);
    if (userId === null) return c.json({ error: "unauthorized" }, 401);
    const rawLimit = c.req.query("limit");
    if (rawLimit === undefined) return c.json(await listDocV2Notifications(db, userId), 200);
    if (!/^\d+$/.test(rawLimit)) return c.json({ error: "invalid_limit" }, 400);
    const limit = Number(rawLimit);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) return c.json({ error: "invalid_limit" }, 400);
    return c.json(await listDocV2Notifications(db, userId, { limit }), 200);
  });
  app.post("/api/notifications/read", async (c) => {
    if (principal !== true) {
      const rejected = cookieMutationGuard(c, publicOrigin);
      if (rejected !== null) return c.json({ error: rejected }, rejected === "origin_not_allowed" ? 403 : 415);
    }
    const userId = await userIdOf(c);
    if (userId === null) return c.json({ error: "unauthorized" }, 401);
    const body = (await c.req.json().catch(() => null)) as { ids?: unknown; all?: unknown } | null;
    if (body === null) return c.json({ error: "invalid_body" }, 400);
    if (body.all === true) return c.json(await markDocV2NotificationsRead(db, userId, { all: true }), 200);
    if (!Array.isArray(body.ids) || body.ids.some((entry) => typeof entry !== "string" || !isUuid(entry)))
      return c.json({ error: "invalid_ids" }, 400);
    if (body.ids.length > MAX_READ_IDS) return c.json({ error: "too_many_ids" }, 400);
    return c.json(await markDocV2NotificationsRead(db, userId, { ids: body.ids as string[] }), 200);
  });
  return app;
}
