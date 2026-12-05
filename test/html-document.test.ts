import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { Hono } from "hono";

import { htmlDocumentResponseSchema } from "@artiflow/contracts/document";

import {
  artifactComments,
  artifactRevisions,
  artifacts,
} from "../apps/api/src/adapters/postgres/db/artifact-schema.ts";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import type { Storage } from "../apps/api/src/adapters/storage/client.ts";
import { newRevisionStorageKey } from "../apps/api/src/adapters/storage/s3.ts";
import { createEditingApp, type EditingOptions } from "../apps/api/src/routes/editing.ts";
import { withDocumentPolicy } from "../apps/api/src/viewer/artifact.ts";
import { htmlBridgeScript } from "../apps/api/src/viewer/html-bridge-script.ts";
import type { McpClaims } from "../apps/api/src/mcp/mount.ts";

const ORIGIN = "http://127.0.0.1:5173";
const OWNER_ID = "0f0e6d5c-4b3a-4928-8176-655443322110";
const ARTIFACT_ID = "11111111-1111-4111-8111-111111111111";
const CURRENT_REV = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OLDER_REV = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MISSING_REV = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

type Chain = Promise<unknown[]> & Record<string, (argument?: unknown) => Chain>;

const paramsOf = (fragment: unknown): unknown[] => {
  const chunks = (fragment as { queryChunks?: unknown[] } | undefined)?.queryChunks ?? [];
  return chunks.flatMap((chunk) => {
    const value = (chunk as { value?: unknown } | undefined)?.value;
    return value === undefined ? paramsOf(chunk) : [value];
  });
};

const chainOf = (read: (where?: unknown) => unknown[]): Chain =>
  Object.assign(
    Promise.resolve().then(() => read()),
    {
      leftJoin: (): Chain => chainOf(read),
      innerJoin: (): Chain => chainOf(read),
      where: (where?: unknown): Chain => chainOf(() => read(where)),
      orderBy: (): Chain => chainOf(read),
      limit: (): Chain => chainOf(read),
      for: (): Chain => chainOf(read),
      $dynamic: (): Chain => chainOf(read),
    },
  ) as unknown as Chain;

type WorldInput = {
  html?: string;
  older?: string;
  kind?: string;
  access?: string;
  visible?: boolean;
  comments?: unknown[];
};

const worldOf = (input: WorldInput = {}) => {
  const objects = new Map<string, Uint8Array>();
  const store = (text: string) => {
    const bytes = new TextEncoder().encode(text);
    const key = newRevisionStorageKey();
    objects.set(key, bytes);
    return { key, sha256: digestOf(bytes), bytes };
  };
  const current = store(input.html ?? "<h1>current</h1>");
  const older = store(input.older ?? "<h1>older</h1>");
  const kind = input.kind ?? "html";
  const visible = input.visible !== false;
  const artifact = {
    id: ARTIFACT_ID,
    ownerId: OWNER_ID,
    kind,
    title: "Page",
    revisionId: CURRENT_REV,
    revisionNumber: 2,
    storageKey: current.key,
    sha256: current.sha256,
    publishedSeq: 2,
    access: input.access ?? "owner",
  };
  const revisions = [
    {
      id: OLDER_REV,
      revisionNumber: 1,
      sizeBytes: older.bytes.length,
      storageKey: older.key,
      sha256: older.sha256,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    },
    {
      id: CURRENT_REV,
      revisionNumber: 2,
      sizeBytes: current.bytes.length,
      storageKey: current.key,
      sha256: current.sha256,
      createdAt: new Date("2026-02-01T00:00:00.000Z"),
    },
  ];
  const database = {
    db: {
      select: () => ({
        from: (table: unknown) => {
          const read = (where?: unknown): unknown[] => {
            if (!visible) return [];
            if (table === artifacts) return [artifact];
            if (table === artifactRevisions) {
              const ids = new Set(paramsOf(where).filter((value) => typeof value === "string"));
              return ids.size === 0 ? revisions : revisions.filter((row) => ids.has(row.id));
            }
            if (table === artifactComments) return input.comments ?? [];
            return [];
          };
          return chainOf(read);
        },
      }),
    },
  } as unknown as Database;
  const storage = {
    client: {
      send: async (command: { constructor: { name: string }; input: Record<string, unknown> }): Promise<unknown> => {
        const bytes = objects.get(String(command.input.Key ?? ""));
        if (command.constructor.name === "HeadObjectCommand") {
          if (!bytes) throw new Error("missing");
          return { ContentLength: bytes.length };
        }
        if (command.constructor.name === "GetObjectCommand") {
          if (!bytes) throw new Error("missing");
          return {
            Body: (async function* (): AsyncIterable<Uint8Array> {
              yield bytes;
            })(),
          };
        }
        throw new Error(`unexpected command ${command.constructor.name}`);
      },
    },
    bucket: "test-bucket",
    checkBucket: async (): Promise<void> => undefined,
    destroy: (): void => undefined,
  } as unknown as Storage;
  return { database, storage, current, older };
};

const sessionAuth = {
  api: { getSession: async () => ({ user: { id: OWNER_ID } }) },
} as unknown as EditingOptions["auth"];

const bearerOf =
  (claims: McpClaims): NonNullable<EditingOptions["bearerVerifier"]> =>
  async (request, handler) =>
    handler(request, claims);

const appOf = (input: WorldInput = {}, bearer?: McpClaims) => {
  const world = worldOf(input);
  const app = new Hono();
  app.route(
    "/",
    createEditingApp({
      database: world.database,
      auth: sessionAuth,
      storage: world.storage,
      publicOrigin: ORIGIN,
      ...(bearer === undefined ? {} : { bearerVerifier: bearerOf(bearer) }),
    }),
  );
  return { app, world };
};

type Reply = { status: number; json: Record<string, unknown> | null; headers: Headers; text: string };

const get = async (
  app: Hono,
  path: string,
  headers: Record<string, string> = { cookie: "session=one" },
): Promise<Reply> => {
  const response = await app.request(path, { method: "GET", headers });
  const text = await response.text();
  return {
    status: response.status,
    text,
    json: text.startsWith("{") ? (JSON.parse(text) as Record<string, unknown>) : null,
    headers: response.headers,
  };
};

const documentPath = (query = ""): string => `/api/artifacts/${ARTIFACT_ID}/document${query}`;

const served = async (html: string, query = "") => {
  const { app } = appOf({ html });
  return get(app, documentPath(query));
};

test("the served document starts with the document policy after a BOM, a doctype and hostile content", async () => {
  const policy = '<meta http-equiv="content-security-policy"';
  const bom = await served("\uFEFF<h1>bom</h1>");
  assert.equal(bom.status, 200);
  assert.equal(String(bom.json?.html).startsWith(`\uFEFF${policy}`), true);
  const typed = await served("<!DOCTYPE html><h1>typed</h1>");
  assert.equal(String(typed.json?.html).startsWith(`<!DOCTYPE html>${policy}`), true);
  for (const hostile of [
    "</script><h1>closed</h1>",
    '<meta http-equiv="content-security-policy" content="default-src *"><h1>copy</h1>',
    '<base href="https://evil.example/"><h1>base</h1>',
  ]) {
    const reply = await served(hostile);
    const html = String(reply.json?.html);
    const nonce = String(reply.json?.nonce);
    assert.equal(
      html,
      `${withDocumentPolicy(hostile)}${htmlBridgeScript({ nonce, pins: [] })}`,
      `${hostile} is the sealed bytes followed by the bridge`,
    );
    assert.equal(html.startsWith(policy), true, hostile);
    assert.ok(html.indexOf(hostile) > policy.length, hostile);
    assert.ok(html.slice(withDocumentPolicy(hostile).length).includes("data-artiflow-bridge"), hostile);
  }
  assert.ok(String(typed.json?.html).includes("default-src"));
});

test("two responses carry different nonces and the bridge script carries that nonce", async () => {
  const { app } = appOf({ html: "<h1>once</h1>" });
  const first = await get(app, documentPath());
  const second = await get(app, documentPath());
  assert.equal(first.status, 200);
  assert.equal(htmlDocumentResponseSchema.safeParse(first.json).success, true);
  const left = String(first.json?.nonce);
  const right = String(second.json?.nonce);
  assert.notEqual(left, right);
  assert.match(left, /^[0-9a-f-]{36}$/);
  const html = String(first.json?.html);
  assert.ok(html.includes(`data-nonce="${left}"`), "the bridge element carries the response nonce");
  assert.ok(html.includes(`const NONCE = ${JSON.stringify(left)}`), "the bridge script carries the same nonce");
  assert.equal(html.includes(right), false);
});

test("a pinned revision serves that revision's bytes and an unknown revision is not found", async () => {
  const { app, world } = appOf({ html: "<h1>current</h1>", older: "<h1>older</h1>" });
  const current = await get(app, documentPath());
  const pinned = await get(app, documentPath(`?revision=${OLDER_REV}`));
  const missing = await get(app, documentPath(`?revision=${MISSING_REV}`));
  const malformed = await get(app, documentPath("?revision=not-a-revision"));
  assert.equal(current.json?.revisionId, CURRENT_REV);
  assert.equal(String(current.json?.html).includes("<h1>current</h1>"), true);
  assert.equal(pinned.status, 200);
  assert.equal(pinned.json?.revisionId, OLDER_REV);
  assert.equal(pinned.json?.revisionNumber, 1);
  assert.equal(pinned.json?.sha256, world.older.sha256);
  assert.equal(String(pinned.json?.html).includes("<h1>older</h1>"), true);
  assert.equal(String(pinned.json?.html).includes("<h1>current</h1>"), false);
  assert.deepEqual([missing.status, missing.json], [404, { error: "revision_not_found" }]);
  assert.deepEqual([malformed.status, malformed.json], [404, { error: "revision_not_found" }]);
  assert.equal(current.headers.get("cache-control"), "no-store");
  assert.equal(current.headers.get("x-content-type-options"), "nosniff");
});

test("a canvas is not an html document, a hidden artifact is not found, and a reader may not comment", async () => {
  const canvas = await get(appOf({ kind: "canvas" }).app, documentPath());
  const hidden = await get(appOf({ visible: false }).app, documentPath());
  const reader = await get(appOf({ access: "reader" }).app, documentPath());
  assert.deepEqual([canvas.status, canvas.json], [409, { error: "not_html" }]);
  assert.deepEqual([hidden.status, hidden.json], [404, { error: "not_found" }]);
  assert.equal(reader.status, 200);
  assert.equal(reader.json?.canComment, false);
});

test("a bearer with artifacts:read receives the document and a narrow token does not", async () => {
  const allowed = appOf({}, { userId: OWNER_ID, scopes: ["artifacts:read"] });
  const opened = await get(allowed.app, documentPath(), { authorization: "Bearer one" });
  assert.equal(opened.status, 200);
  assert.equal(opened.json?.canComment, true);
  const narrow = appOf({}, { userId: OWNER_ID, scopes: ["artifacts:write"] });
  const refused = await get(narrow.app, documentPath(), { authorization: "Bearer one" });
  assert.equal(refused.status, 401);
  assert.equal(refused.json?.error, "insufficient_scope");
});

test("the bridge carries the artifact's pins and not the comment body", async () => {
  const { app } = appOf({
    html: "<h1 id='hero'>Hero</h1>",
    comments: [
      {
        id: "comment-one",
        authorId: OWNER_ID,
        authorName: "Ann",
        authorImage: null,
        anchor: { kind: "element", selector: "#hero", point: { x: 0.25, y: 0.5 }, textHint: "Hero" },
        body: "secret body text",
        parentId: null,
        tabId: null,
        resolvedAt: null,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ],
  });
  const reply = await get(app, documentPath());
  const html = String(reply.json?.html);
  assert.equal(reply.json?.canComment, true);
  assert.ok(html.includes("#hero"), "the pin selector reaches the bridge");
  assert.equal(html.includes("secret body text"), false, "the comment body stays out of the document");
});
