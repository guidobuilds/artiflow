import assert from "node:assert/strict";
import { test } from "node:test";

import { Hono } from "hono";

import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { createSharingApp } from "../apps/api/src/routes/sharing.ts";

const ARTIFACT = "11111111-1111-4111-8111-111111111111";
const OWNER = "22222222-2222-4222-8222-222222222222";
const ORIGIN = "https://app.test";

const appFor = (kind: string): Hono => {
  const artifact = { id: ARTIFACT, ownerId: OWNER, title: "Legacy", kind };
  const chain = {
    from: () => chain,
    where: () => Promise.resolve([artifact]),
    limit: () => Promise.resolve([artifact]),
  };
  const db = { select: () => chain } as unknown as Database["db"];
  const app = new Hono();
  app.route(
    "/",
    createSharingApp({
      database: { db } as unknown as Database,
      auth: { api: { getSession: async () => null } } as never,
      publicOrigin: ORIGIN,
      principal: true,
    }),
  );
  return app;
};

const principal = (): Record<string, string> => ({
  "x-artiflow-principal": JSON.stringify({ userId: OWNER, scopes: ["artifacts:write"] }),
  "content-type": "application/json",
});

test("creating a public link refuses an unsupported legacy artifact with a typed wrong_kind", async () => {
  const response = await appFor("markdown").request(`/api/artifacts/${ARTIFACT}/links`, {
    method: "POST",
    headers: principal(),
    body: "{}",
  });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "wrong_kind" });
});
