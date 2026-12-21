import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { Hono } from "hono";

import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { createLibraryApp, type LibraryOptions } from "../apps/api/src/routes/library.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";

const OWNER = "user-owner";
const ORIGIN = "http://localhost";
const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

const auth: LibraryOptions["auth"] = {
  api: {
    getSession: async () => ({ user: { id: OWNER }, session: { id: "session-one" } }),
  },
} as unknown as LibraryOptions["auth"];

const rowOf = (kind: string, id: string, bytes: Uint8Array) => ({
  id,
  ownerId: OWNER,
  title: `${kind} row`,
  kind,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  observedSizeBytes: bytes.length,
  currentRevisionId: `revision-${id}`,
  revisionId: `revision-${id}`,
  revisionNumber: 1,
  revisionCount: 1,
  sha256: digest(new TextDecoder().decode(bytes)),
  sizeBytes: bytes.length,
  storageKey: `artifacts/${id}`,
  access: "owner",
  formatVersion: 2,
  deletedAt: null,
});

const fakeDatabase = (rows: unknown[]): Database => {
  const chain = () => {
    const query = Promise.resolve().then(() => rows) as Promise<unknown[]> & Record<string, unknown>;
    for (const name of ["select", "from", "leftJoin", "innerJoin", "where", "orderBy", "limit", "groupBy", "for"])
      query[name] = () => query;
    return query;
  };
  return {
    db: {
      select: chain,
    },
  } as unknown as Database;
};

const appFor = (rows: unknown[], bytes = new Map<string, Uint8Array>()) => {
  const { store, driver } = memoryStore();
  for (const [key, value] of bytes) driver.seed(key, value);
  const app = new Hono();
  app.route(
    "/",
    createLibraryApp({
      database: fakeDatabase(rows),
      auth,
      store,
      publicOrigin: ORIGIN,
    }),
  );
  return app;
};

test("a mixed library keeps every valid kind and never classifies obsolete rows as HTML", async () => {
  const kinds = ["doc", "html", "canvas", "deck", "markdown", "pptx"];
  const rows = kinds.map((kind, index) => rowOf(kind, `artifact-${index}`, new TextEncoder().encode(kind)));
  const app = appFor(rows);
  const response = await app.request("/api/artifacts", { headers: { cookie: "session=one" } });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { artifacts: { id: string; kind: string }[] };
  assert.deepEqual(
    body.artifacts.map((entry) => entry.kind),
    ["doc", "html", "canvas", "deck", "unknown", "unknown"],
    "obsolete and unknown rows surface as unknown without disturbing valid kinds",
  );
});

test("the viewer refuses an obsolete kind instead of wrapping its bytes as HTML", async () => {
  const bytes = new TextEncoder().encode("<script>alert(1)</script>");
  const row = rowOf("markdown", "artifact-old", bytes);
  const app = appFor([row], new Map([[row.storageKey, bytes]]));
  const response = await app.request("/artifact/artifact-old", { headers: { cookie: "session=one" } });
  assert.equal(response.status, 409);
  const body = (await response.json()) as { error: string };
  assert.equal(body.error, "wrong_kind");
  const text = JSON.stringify(body);
  assert.equal(text.includes("<script>"), false, "the old bytes are never served as an HTML page");
  assert.equal(text.includes('sandbox="allow-scripts"'), false);
});

test("valid HTML rows still render through the viewer as before", async () => {
  const bytes = new TextEncoder().encode("<!doctype html><html><body><h1>Still HTML</h1></body></html>");
  const row = rowOf("html", "artifact-page", bytes);
  const app = appFor([row], new Map([[row.storageKey, bytes]]));
  const response = await app.request("/artifact/artifact-page", {
    headers: { cookie: "session=one", accept: "text/html" },
  });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/view/artifact-page");
});
