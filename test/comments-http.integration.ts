import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Hono } from "hono";
import { escapeIdentifier, Pool } from "pg";
import { validateDocState, type DocState } from "@artiflow/domain/doc";

import { commitUpload } from "../apps/api/src/application/commit-flow.ts";
import { createDocArtifact } from "../apps/api/src/application/documents/doc-create.ts";
import { persistDocDocumentBatch, type DocActor } from "../apps/api/src/application/documents/doc-persistence.ts";
import { postgresDocStore } from "../apps/api/src/adapters/postgres/doc-store.ts";
import { createUpload, putChunk } from "../apps/api/src/application/staging.ts";
import { createAuth, createAuthApp } from "../apps/api/src/auth.ts";
import { createCommentsApp } from "../apps/api/src/routes/comments.ts";
import { loadConfig } from "../apps/api/src/config.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { createEditingApp } from "../apps/api/src/routes/editing.ts";
import { createShareViewerApp, createSharingApp } from "../apps/api/src/routes/sharing.ts";
import { createStorage, type Storage } from "../apps/api/src/adapters/storage/client.ts";
import { S3Driver } from "../apps/api/src/adapters/storage/s3-driver.ts";
import { ArtifactStore } from "../apps/api/src/application/storage/artifact-store.ts";
import { SCENE_FORMAT_VERSION, canonicalScene, type Scene } from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import { trustedSession } from "./helpers/trusted-accounts.ts";

const DATABASE_URL = process.env.DATABASE_URL ?? "";
const ENV_READY =
  Boolean(DATABASE_URL) &&
  ["ARTIFLOW_S3_ENDPOINT", "ARTIFLOW_S3_BUCKET", "ARTIFLOW_S3_ACCESS_KEY_ID", "ARTIFLOW_S3_SECRET_ACCESS_KEY"].every(
    (name) => process.env[name],
  );
const config = ENV_READY ? loadConfig(process.env) : undefined;
const publicOrigin = config?.publicOrigin ?? "";
const SKIP = ENV_READY ? false : "DATABASE_URL or S3 missing";
const MUTATION = { "content-type": "application/json", origin: publicOrigin };
type User = { cookie: string; userId: string; email: string };
type Comment = {
  id: string;
  body: string;
  anchor: { kind: string; quotedText?: string } | null;
  authorId: string;
  author: { id: string; name: string; image: string | null };
  resolvedAt: string | null;
  replies: Comment[];
  canDelete: boolean;
};
let admin: Pool, pool: Pool, storage: Storage, driver: S3Driver, store: ArtifactStore;
let server: ReturnType<typeof serve>;
let database: Database;
let baseUrl = "",
  databaseName = "",
  doc = "",
  html = "",
  other = "",
  docRevision = "",
  htmlRevision = "";
let owner: User, reader: User, editor: User, commenter: User, stranger: User;
const usedKeys = new Set<string>();
const request = async (path: string, user?: User, method = "GET", body?: unknown, headers = MUTATION) => {
  const response = await fetch(baseUrl + path, {
    method,
    headers: { ...headers, ...(user ? { cookie: user.cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10_000),
  });
  return {
    status: response.status,
    json: (await response.json()) as {
      error?: string;
      id?: string;
      comments?: Comment[];
      links?: { id: string; showComments?: boolean }[];
      revisionId?: string;
      revisionNumber?: number;
      sha256?: string;
      canComment?: boolean;
      seq?: number;
      doc?: unknown;
    },
  };
};
const revisionKeyOf = async (revisionId: string): Promise<string> => {
  const row = await pool.query<{ storageKey: string }>(`select "storageKey" from "artifactRevisions" where "id" = $1`, [
    revisionId,
  ]);
  const storageKey = row.rows[0]?.storageKey;
  assert.ok(typeof storageKey === "string", "the revision row names its own storage key");
  return storageKey;
};
const currentRevisionOf = async (artifactId: string): Promise<string> => {
  const row = await pool.query<{ currentRevisionId: string | null }>(
    `select "currentRevisionId" from "artifacts" where "id" = $1`,
    [artifactId],
  );
  const revisionId = row.rows[0]?.currentRevisionId;
  assert.ok(typeof revisionId === "string" && revisionId !== "", "the seeded artifact holds a current revision");
  return revisionId;
};
const seedUser = async (label: string): Promise<User> => {
  const user = await trustedSession(
    { database, baseUrl, origin: publicOrigin },
    { name: label, email: `comments-${label}-${randomUUID()}@example.test` },
  );
  return { cookie: user.cookie, userId: user.userId, email: user.email };
};
const seed = async (text: string, kind?: "canvas" | "deck") => {
  const bytes = Buffer.from(text);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const uploadId = randomUUID();
  assert.equal(
    (
      await createUpload(database.db, {
        ownerId: owner.userId,
        uploadId,
        declaredSizeBytes: bytes.length,
        declaredSha256: sha256,
      })
    ).ok,
    true,
  );
  assert.equal(
    (await putChunk(database.db, { ownerId: owner.userId, uploadId, chunkIndex: 0, sizeBytes: bytes.length, sha256 }))
      .ok,
    true,
  );
  const result = await commitUpload({
    database,
    artifactStore: store,
    ownerId: owner.userId,
    uploadId,
    bytes,
    title: "Comments test",
    kind,
  });
  assert.ok(result.ok);
  usedKeys.add(result.value.storageKey);
  return result.value.artifactId;
};
const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const docStateValidation = validateDocState({
  formatVersion: 2,
  kind: "doc",
  doc: {
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      { type: "heading", attrs: { nodeId: nodeIdOf(1), level: 1 }, content: [{ type: "text", text: "Hello" }] },
      { type: "paragraph", attrs: { nodeId: nodeIdOf(2) }, content: [{ type: "text", text: "Body" }] },
    ],
  },
});
assert.equal(docStateValidation.ok, true, docStateValidation.ok ? "" : docStateValidation.error.reason);
if (!docStateValidation.ok) throw new Error("invalid Doc fixture");
const DOC_STATE: DocState = docStateValidation.value;
const seedDoc = async (): Promise<string> => {
  const result = await createDocArtifact({
    database,
    artifactStore: store,
    ownerId: owner.userId,
    title: "Comments test",
    state: DOC_STATE,
  });
  if (!result.ok) throw new Error(`seed refused: ${result.reason}`);
  usedKeys.add(await revisionKeyOf(result.value.revisionId));
  return result.value.artifactId;
};
const path = () => `/api/artifacts/${doc}/comments`;
const anchor = {
  kind: "doc" as const,
  tabId: "main",
  nodeId: nodeIdOf(1),
  targetKind: "text" as const,
  start: 0,
  end: 5,
  quotedText: "Hello",
};
const payload = { anchor, body: "A comment", expectedRevisionId: "" };
const changeDocSource = async (artifactId: string, markdown: string): Promise<void> => {
  const docStore = postgresDocStore(database);
  const drafts = await docStore.readDocDrafts({ artifactId });
  const main = drafts.drafts.find((draft) => draft.tabId === "main");
  assert.ok(main, "the seeded Doc holds a main draft");
  const actor: DocActor = {
    authorId: owner.userId,
    authorKind: "person",
    surface: "web",
    sessionId: "comments-http-session",
    incarnation: "comments-http-incarnation",
    scopes: ["artifacts:read", "artifacts:write"],
  };
  const result = await persistDocDocumentBatch({
    store: docStore,
    artifactId,
    requestKey: `comments-http-change-${randomUUID()}`,
    actor,
    operations: [
      {
        kind: "tab_batch",
        tabId: "main",
        baseSeq: main.seq,
        operations: [
          {
            op: "replace_range",
            target: { nodeId: nodeIdOf(2) },
            start: 0,
            end: 4,
            content: [{ type: "text", text: markdown }],
          },
        ],
      },
    ],
  });
  assert.equal(result.ok, true, result.ok ? "" : `${result.kind}/${result.reason}`);
};
const list = async () => (await request(path(), owner)).json;
const create = async (user: User, body: unknown = payload) => {
  const result = await request(path(), user, "POST", body);
  assert.equal(result.status, 201, JSON.stringify(result));
  assert.ok(result.json.id);
  return result.json.id!;
};
before(async () => {
  if (!config) return;
  const url = new URL(DATABASE_URL);
  assert.equal(
    ["127.0.0.1", "localhost"].includes(url.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "test database must be loopback or ARTIFLOW_TEST_DB=1",
  );
  admin = new Pool({ connectionString: DATABASE_URL, max: 1 });
  databaseName = `artiflow_comments_test_${randomUUID().replaceAll("-", "")}`;
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  const testUrl = new URL(`/${databaseName}`, DATABASE_URL);
  const migratePool = new Pool({ connectionString: testUrl.toString(), max: 1 });
  await migrate(drizzle(migratePool), { migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)) });
  await migratePool.end();
  database = createDatabase(testUrl.toString());
  pool = database.pool;
  storage = createStorage({
    endpoint: new URL(process.env.ARTIFLOW_S3_ENDPOINT ?? "").origin,
    region: process.env.ARTIFLOW_S3_REGION ?? "us-east-1",
    bucket: process.env.ARTIFLOW_S3_BUCKET ?? "",
    accessKeyId: process.env.ARTIFLOW_S3_ACCESS_KEY_ID ?? "",
    secretAccessKey: process.env.ARTIFLOW_S3_SECRET_ACCESS_KEY ?? "",
    forcePathStyle: true,
  });
  driver = new S3Driver(storage);
  store = new ArtifactStore(driver);
  const auth = createAuth(config, database);
  const app = new Hono();
  app.route("/", createAuthApp(auth, config));
  app.route("/", createCommentsApp({ database, auth, store, publicOrigin }));
  app.route("/", createEditingApp({ database, auth, store, publicOrigin }));
  app.route("/", createSharingApp({ database, auth, publicOrigin }));
  app.route("/", createShareViewerApp({ database, store }));
  server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const started = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, () => resolve(started));
  });
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  owner = await seedUser("owner");
  reader = await seedUser("reader");
  editor = await seedUser("editor");
  commenter = await seedUser("commenter");
  stranger = await seedUser("stranger");
  doc = await seedDoc();
  other = await seedDoc();
  html = await seed("<p>Comments html test</p>");
  docRevision = await currentRevisionOf(doc);
  htmlRevision = await currentRevisionOf(html);
  payload.expectedRevisionId = docRevision;
  for (const [user, role] of [
    [reader, "reader"],
    [editor, "editor"],
    [commenter, "commenter"],
  ] as const) {
    assert.equal((await request(`/api/artifacts/${doc}/shares`, owner, "POST", { email: user.email })).status, 201);
    await pool.query(`update "artifactShares" set role = $1 where "artifactId" = $2 and "sharedWithUserId" = $3`, [
      role,
      doc,
      user.userId,
    ]);
  }
});
after(async () => {
  if (!ENV_READY) return;
  for (const key of usedKeys) assert.equal((await driver.delete(key)).ok, true, "the cleanup removed its own object");
  storage.destroy();
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  await pool.end();
  await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName));
  await admin.end();
});

test(
  "permissions: owner/editor/commenter create and resolve; readers only read; strangers hidden",
  { skip: SKIP },
  async () => {
    for (const user of [owner, editor, commenter]) {
      const id = await create(user);
      assert.equal((await request(`${path()}/${id}/resolve`, user, "POST", {})).status, 200);
      assert.ok((await list()).comments!.find((row) => row.id === id)!.resolvedAt);
      assert.equal((await request(`${path()}/${id}/unresolve`, user, "POST", {})).status, 200);
      assert.equal((await list()).comments!.find((row) => row.id === id)!.resolvedAt, null);
    }
    for (const [user, status] of [
      [reader, 403],
      [stranger, 404],
      [undefined, 401],
    ] as const) {
      const before = await list();
      assert.equal((await request(path(), user, "POST", payload)).status, status);
      assert.equal((await request(`${path()}/${before.comments![0]!.id}/resolve`, user, "POST", {})).status, status);
      assert.deepEqual(await list(), before);
    }
    assert.equal((await request(path(), reader)).status, 200);
    assert.equal((await request(path(), reader)).json.canComment, false);
    assert.ok((await list()).comments!.length > 0, "a reader still sees the threads");
    assert.equal((await request(path(), stranger)).status, 404);
    assert.equal((await request(path())).status, 401);
    assert.deepEqual(
      await request(`/api/artifacts/${html}/comments`, owner, "POST", { ...payload, expectedRevisionId: htmlRevision }),
      {
        status: 400,
        json: { error: "unsupported_anchor_kind" },
      },
    );
    const htmlAnchor = { kind: "page-point", x: 0.5, y: 240, viewportWidth: 900 };
    const htmlComment = await request(`/api/artifacts/${html}/comments`, owner, "POST", {
      anchor: htmlAnchor,
      body: "HTML note",
      expectedRevisionId: htmlRevision,
    });
    assert.equal(htmlComment.status, 201, JSON.stringify(htmlComment));
    const htmlThreads = await request(`/api/artifacts/${html}/comments`, owner);
    assert.equal(htmlThreads.status, 200);
    assert.deepEqual(htmlThreads.json.comments![0]!.anchor, htmlAnchor);
    const elementAnchor = {
      kind: "element",
      selector: "p:nth-of-type(1)",
      point: { x: 0.4, y: 0.6 },
      textHint: "Comments html test",
      viewportWidth: 900,
    };
    assert.equal(
      (
        await request(`/api/artifacts/${html}/comments`, owner, "POST", {
          anchor: elementAnchor,
          body: "Element note",
          expectedRevisionId: htmlRevision,
        })
      ).status,
      201,
    );
  },
);

test("authors are entities: id, name and image are returned and no email leaks", { skip: SKIP }, async () => {
  const threads = await list();
  assert.ok(threads.comments!.length > 0);
  for (const thread of threads.comments!) {
    assert.deepEqual(Object.keys(thread.author).sort(), ["id", "image", "name"]);
    assert.equal(thread.author.id, thread.authorId);
    assert.equal(typeof thread.author.name, "string");
    assert.ok(!("email" in thread.author));
    for (const reply of thread.replies) {
      assert.deepEqual(Object.keys(reply.author).sort(), ["id", "image", "name"]);
      assert.ok(!("email" in reply.author));
    }
  }
  assert.equal(JSON.stringify(threads).includes("@example.test"), false, "no participant email is exposed");
});

test("a public link exposes read-only comments only when the owner enabled the option", { skip: SKIP }, async () => {
  const created = await request(`/api/artifacts/${doc}/links`, owner, "POST", {});
  assert.equal(created.status, 201);
  const link = created.json as unknown as { id: string; token: string; showComments: boolean };
  assert.equal(link.showComments, false, "the link option is off by default");
  assert.equal((await request(`/share/${link.token}/comments`)).status, 404);
  const enabled = await request(`/api/artifacts/${doc}/links/${link.id}`, owner, "PATCH", { showComments: true });
  assert.equal(enabled.status, 200);
  const listed = await request(`/api/artifacts/${doc}/links`, owner);
  assert.equal(listed.json.links!.find((row) => row.id === link.id)!.showComments, true);
  const shared = await request(`/share/${link.token}/comments`);
  assert.equal(shared.status, 200);
  assert.ok(shared.json.comments!.length > 0);
  for (const thread of shared.json.comments!) {
    assert.equal(thread.canDelete, false, "the public link never grants deletion");
    assert.ok(!("email" in thread.author));
  }
  assert.equal(JSON.stringify(shared.json).includes("@example.test"), false);
  const rejected = await request(`/api/artifacts/${doc}/links/${link.id}`, reader, "PATCH", { showComments: false });
  assert.equal(rejected.status, 404, "only the owner may change the link option");
  const disabled = await request(`/api/artifacts/${doc}/links/${link.id}`, owner, "PATCH", { showComments: false });
  assert.equal(disabled.status, 200);
  assert.equal((await request(`/share/${link.token}/comments`)).status, 404);
  assert.equal((await request(`/api/artifacts/${doc}/links/${link.id}`, owner, "PATCH", {})).status, 400);
});

test(
  "anchor validation, caps, guards and malformed ids reject without changing threads or document revision",
  { skip: SKIP },
  async () => {
    const before = await list();
    const document = await request(`/api/artifacts/${doc}/document`, owner);
    for (const [body, status, error] of [
      [{ ...payload, anchor: { ...anchor, quotedText: "Wrong" } }, 400, "anchor_mismatch"],
      [{ ...payload, anchor: { ...anchor, end: 999 } }, 400, "invalid_anchor"],
      [{ ...payload, anchor: { ...anchor, start: 4, end: 2 } }, 400, "invalid_anchor"],
      [{ ...payload, anchor: { ...anchor, start: 1.5 } }, 400, "invalid_anchor"],
      [
        {
          ...payload,
          anchor: {
            kind: "element",
            selector: "p",
            point: { x: 0.5, y: 0.5 },
            textHint: "",
            viewportWidth: 800,
          },
        },
        400,
        "unsupported_anchor_kind",
      ],
      [
        { ...payload, anchor: { kind: "page-point", x: 0.5, y: 10, viewportWidth: 800 } },
        400,
        "unsupported_anchor_kind",
      ],
      [{ body: "No anchor" }, 400, "root_requires_anchor"],
      [
        { ...payload, parentId: "11111111-1111-4111-8111-111111111111", body: "Reply with anchor" },
        400,
        "reply_has_no_anchor",
      ],
      [{ ...payload, body: " " }, 400, "body_required"],
      [{ ...payload, body: "x".repeat(4001) }, 413, "too_large"],
      [{ ...payload, anchor: { ...anchor, quotedText: "x".repeat(2001) } }, 413, "too_large"],
      [{ parentId: randomUUID(), body: "x" }, 404, "comment_not_found"],
      [{ parentId: "bad", body: "x" }, 404, "comment_not_found"],
    ] as const) {
      assert.deepEqual(await request(path(), owner, "POST", body), { status, json: { error } });
      assert.deepEqual(await list(), before);
      assert.deepEqual(await request(`/api/artifacts/${doc}/document`, owner), document);
    }
    assert.equal(
      (await request(path(), owner, "POST", payload, { ...MUTATION, origin: "https://evil.test" })).status,
      403,
    );
    assert.equal(
      (await request(path(), owner, "POST", payload, { ...MUTATION, "content-type": "text/plain" })).status,
      415,
    );
    assert.equal((await request("/api/artifacts/bad/comments", owner)).status, 404);
    assert.equal((await request(`${path()}/bad/resolve`, owner, "POST", {})).status, 404);
    assert.deepEqual(await list(), before);
    await create(owner, {
      anchor,
      body: "x".repeat(4000),
      expectedRevisionId: docRevision,
    });
  },
);

test(
  "a root names the revision it was written against: a stale one conflicts and writes nothing",
  { skip: SKIP },
  async () => {
    const htmlPath = `/api/artifacts/${html}/comments`;
    const before = await request(htmlPath, owner);
    const document = await request(`/api/artifacts/${html}/document`, owner);
    assert.deepEqual(
      await request(htmlPath, owner, "POST", {
        anchor: { kind: "page-point", x: 0.5, y: 240, viewportWidth: 900 },
        body: "A comment",
        expectedRevisionId: randomUUID(),
      }),
      { status: 409, json: { error: "revision_conflict" } },
      "a well-formed revision that is not the current one is a conflict, not a write",
    );
    assert.deepEqual(await request(htmlPath, owner), before, "a conflicted root adds no thread");
    const afterDoc = await request(`/api/artifacts/${html}/document`, owner);
    assert.deepEqual(
      [afterDoc.json.revisionId, afterDoc.json.revisionNumber, afterDoc.json.sha256],
      [document.json.revisionId, document.json.revisionNumber, document.json.sha256],
      "and the document revision is untouched",
    );
    assert.equal(typeof htmlRevision, "string");
  },
);

test(
  "threads: replies ordered, nesting refused, resolve roots only, author/owner deletion cascades",
  { skip: SKIP },
  async () => {
    const id = await create(commenter);
    const reply = await create(editor, { parentId: id, body: "First reply" });
    const second = await create(owner, { parentId: id, body: "Second reply" });
    const before = await list();
    assert.deepEqual(
      before.comments!.find((row) => row.id === id)!.replies.map((row) => row.id),
      [reply, second],
    );
    assert.equal((await request(path(), editor, "POST", { parentId: reply, body: "Nested" })).status, 400);
    assert.equal((await request(`${path()}/${reply}/resolve`, owner, "POST", {})).status, 400);
    assert.equal((await request(`${path()}/${id}`, editor, "DELETE", {})).status, 403);
    assert.equal(
      (
        await request(`/api/artifacts/${other}/comments`, owner, "POST", {
          parentId: id,
          body: "Other",
        })
      ).status,
      404,
    );
    assert.deepEqual(await list(), before);
    assert.equal((await request(`${path()}/${reply}`, editor, "DELETE", {})).status, 200);
    assert.deepEqual(
      (await list()).comments!.find((row) => row.id === id)!.replies.map((row) => row.id),
      [second],
    );
    assert.equal((await request(`${path()}/${id}`, commenter, "DELETE", {})).status, 200);
    assert.ok(!(await list()).comments!.some((row) => row.id === id));
    assert.equal((await request(`${path()}/${second}/resolve`, owner, "POST", {})).status, 404);
    const owned = await create(editor);
    assert.equal((await request(`${path()}/${owned}`, owner, "DELETE", {})).status, 200);
  },
);

test(
  "commenting never changes revisions; changed source leaves original anchors and quotes visible",
  { skip: SKIP },
  async () => {
    const documentPath = `/api/artifacts/${doc}/document`;
    const current = await request(documentPath, owner);
    const id = await create(owner);
    assert.deepEqual(await request(documentPath, owner), current);
    await changeDocSource(doc, "Changed paragraph.");
    const changed = await request(documentPath, owner);
    assert.equal(changed.json.revisionId, current.json.revisionId, "a draft edit keeps the published revision pointer");
    assert.equal(JSON.stringify(changed.json.doc).includes("Changed paragraph."), true);
    const root = (await list()).comments!.find((row) => row.id === id)!;
    assert.equal(root.anchor!.kind, "doc");
    assert.equal(root.anchor!.quotedText, "Hello");
    assert.equal(root.body, payload.body);
  },
);

const SCENE_ART_HTML = '<!doctype html><html><body><button data-testid="cta">Start free</button></body></html>';
const designScene = (): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [
      {
        id: "home",
        name: "Home",
        x: 0,
        y: 0,
        w: 400,
        h: 300,
        page: "page-1",
        nodes: [{ id: "live", type: "rect", x: 40, y: 20, w: 100, h: 60, fill: "#ffffff" }],
      },
      {
        id: "art",
        name: "Artboard",
        x: 400,
        y: 0,
        w: 390,
        h: 640,
        page: "page-1",
        html: SCENE_ART_HTML,
        mode: "fixed",
      },
    ],
  }) as unknown as Scene;
const deckScene = (): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [
      {
        id: "slide-1",
        name: "Slide 1",
        x: 0,
        y: 0,
        w: 1280,
        h: 720,
        page: "page-1",
        nodes: [{ id: "slide-node", type: "text", x: 40, y: 40, w: 320, h: 60, text: "Hello" }],
      },
    ],
  }) as unknown as Scene;
const boardAnchor = { kind: "board-point", boardId: "home", nodeId: "live", x: 0.25, y: 0.5 };
const artboardAnchor = {
  kind: "artboard-point",
  boardId: "art",
  htmlDigest: sceneArtboardDigest(SCENE_ART_HTML),
  selector: 'button[data-testid="cta"]',
  textHint: "Start free",
  x: 0.4,
  y: 0.6,
  viewportWidth: 1280,
};
const interiorAnchor = {
  kind: "interior-point",
  frameId: "art",
  nodeId: "0/1/0",
  tag: "button",
  digest: "0123456789abcdef",
  point: { x: 0.4, y: 0.6 },
};
const slideAnchor = { kind: "slide-point", slideId: "slide-1", nodeId: "slide-node", x: 0.25, y: 0.5 };

const DECK_SLIDE_HTML = '<!doctype html><html><body><button data-testid="cta">Start free</button></body></html>';
const deckHtmlScene = (): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [
      {
        id: "slide-html",
        name: "HTML slide",
        x: 0,
        y: 0,
        w: 1280,
        h: 720,
        page: "page-1",
        html: DECK_SLIDE_HTML,
        mode: "fixed",
      },
      {
        id: "slide-plain",
        name: "Plain slide",
        x: 1280,
        y: 0,
        w: 1280,
        h: 720,
        page: "page-1",
        nodes: [{ id: "plain-node", type: "text", x: 40, y: 40, w: 320, h: 60, text: "Hello" }],
      },
    ],
  }) as unknown as Scene;
const deckArtboardAnchor = {
  kind: "artboard-point",
  boardId: "slide-html",
  htmlDigest: sceneArtboardDigest(DECK_SLIDE_HTML),
  selector: 'button[data-testid="cta"]',
  textHint: "Start free",
  x: 0.4,
  y: 0.6,
  viewportWidth: 1280,
};
const deckBoardAnchor = { kind: "board-point", boardId: "slide-plain", nodeId: "plain-node", x: 0.25, y: 0.5 };
const deckInteriorAnchor = {
  kind: "interior-point",
  frameId: "slide-html",
  nodeId: "0/1/0",
  tag: "button",
  digest: "0123456789abcdef",
  point: { x: 0.4, y: 0.6 },
};
const draftStateOf = async (artifactId: string): Promise<{ tabs: number; drafts: number }> => {
  const rows = await pool.query<{ tabs: number; drafts: number }>(
    `select (select count(*)::int from "documentTabs" where "artifactId" = $1) as tabs, (select count(*)::int from "documentDrafts" where "artifactId" = $1) as drafts`,
    [artifactId],
  );
  return rows.rows[0]!;
};

test("commenting on a never-opened design and presentation saves every anchor kind", { skip: SKIP }, async () => {
  const design = await seed(canonicalScene(designScene()), "canvas");
  const deck = await seed(canonicalScene(deckScene()), "deck");
  assert.deepEqual(await draftStateOf(design), { tabs: 0, drafts: 0 });
  assert.deepEqual(await draftStateOf(deck), { tabs: 0, drafts: 0 });
  const designRevision = await currentRevisionOf(design);
  const deckRevision = await currentRevisionOf(deck);
  for (const anchor of [boardAnchor, artboardAnchor, interiorAnchor]) {
    const created = await request(`/api/artifacts/${design}/comments`, owner, "POST", {
      anchor,
      body: "Design note",
      expectedRevisionId: designRevision,
    });
    assert.equal(created.status, 201, JSON.stringify(created));
  }
  assert.deepEqual(await draftStateOf(deck), { tabs: 0, drafts: 0 });
  const deckCreated = await request(`/api/artifacts/${deck}/comments`, owner, "POST", {
    anchor: slideAnchor,
    body: "Slide note",
    expectedRevisionId: deckRevision,
  });
  assert.equal(deckCreated.status, 201, JSON.stringify(deckCreated));
  const designThreads = await request(`/api/artifacts/${design}/comments`, owner);
  assert.equal(designThreads.status, 200);
  assert.equal(designThreads.json.comments!.length, 3);
  const deckThreads = await request(`/api/artifacts/${deck}/comments`, owner);
  assert.equal(deckThreads.status, 200);
  assert.equal(deckThreads.json.comments!.length, 1);
});

test(
  "a deck accepts an artboard-point on its HTML slide with replies, resolve and refusals",
  { skip: SKIP },
  async () => {
    const deck = await seed(canonicalScene(deckHtmlScene()), "deck");
    const revision = await currentRevisionOf(deck);
    const deckPath = `/api/artifacts/${deck}/comments`;
    const created = await request(deckPath, owner, "POST", {
      anchor: deckArtboardAnchor,
      body: "HTML slide note",
      expectedRevisionId: revision,
    });
    assert.equal(created.status, 201, JSON.stringify(created));
    const id = created.json.id!;
    const listed = await request(deckPath, owner);
    assert.equal(listed.status, 200);
    assert.equal(listed.json.comments!.length, 1);
    assert.deepEqual(listed.json.comments![0]!.anchor, deckArtboardAnchor);
    const reply = await request(deckPath, owner, "POST", { parentId: id, body: "Slide reply" });
    assert.equal(reply.status, 201, JSON.stringify(reply));
    const replied = await request(deckPath, owner);
    assert.deepEqual(
      replied.json.comments![0]!.replies.map((row) => row.id),
      [reply.json.id],
    );
    const resolved = await request(`${deckPath}/${id}/resolve`, owner, "POST", {});
    assert.equal(resolved.status, 200);
    assert.ok((await request(deckPath, owner)).json.comments![0]!.resolvedAt);
    const unresolved = await request(`${deckPath}/${id}/unresolve`, owner, "POST", {});
    assert.equal(unresolved.status, 200);
    assert.equal((await request(deckPath, owner)).json.comments![0]!.resolvedAt, null);
    for (const [anchor, error] of [
      [{ ...deckArtboardAnchor, boardId: "gone" }, "unknown_frame"],
      [{ ...deckArtboardAnchor, boardId: "slide-plain" }, "unknown_source"],
      [{ ...deckArtboardAnchor, htmlDigest: "a".repeat(64) }, "revision_mismatch"],
      [deckBoardAnchor, "unsupported_anchor_kind"],
      [deckInteriorAnchor, "unsupported_anchor_kind"],
    ] as const) {
      const refused = await request(deckPath, owner, "POST", { anchor, body: "Refused", expectedRevisionId: revision });
      assert.deepEqual(refused, { status: 400, json: { error } });
    }
    assert.equal((await request(deckPath, owner)).json.comments!.length, 1, "refusals add no thread");
    const deleted = await request(`${deckPath}/${id}`, owner, "DELETE");
    assert.equal(deleted.status, 200);
    assert.deepEqual((await request(deckPath, owner)).json.comments, []);
  },
);

test("a user without access to a never-opened design is refused and creates no draft", { skip: SKIP }, async () => {
  const design = await seed(canonicalScene(designScene()), "canvas");
  const revision = await currentRevisionOf(design);
  assert.deepEqual(await draftStateOf(design), { tabs: 0, drafts: 0 });
  const strangerResult = await request(`/api/artifacts/${design}/comments`, stranger, "POST", {
    anchor: boardAnchor,
    body: "No access",
    expectedRevisionId: revision,
  });
  assert.deepEqual(strangerResult, { status: 404, json: { error: "not_found" } });
  assert.deepEqual(await draftStateOf(design), { tabs: 0, drafts: 0 });
  assert.equal((await request(`/api/artifacts/${design}/shares`, owner, "POST", { email: reader.email })).status, 201);
  await pool.query(`update "artifactShares" set role = 'reader' where "artifactId" = $1 and "sharedWithUserId" = $2`, [
    design,
    reader.userId,
  ]);
  const readerResult = await request(`/api/artifacts/${design}/comments`, reader, "POST", {
    anchor: boardAnchor,
    body: "Reader note",
    expectedRevisionId: revision,
  });
  assert.deepEqual(readerResult, { status: 403, json: { error: "forbidden" } });
  assert.deepEqual(await draftStateOf(design), { tabs: 0, drafts: 0 });
});

test(
  "eight concurrent comments on a never-opened design all succeed and a plain request answers",
  { skip: SKIP },
  async () => {
    const design = await seed(canonicalScene(designScene()), "canvas");
    const revision = await currentRevisionOf(design);
    assert.deepEqual(await draftStateOf(design), { tabs: 0, drafts: 0 });
    const results = await Promise.all(
      Array.from({ length: 8 }, (_value, index) =>
        request(`/api/artifacts/${design}/comments`, owner, "POST", {
          anchor: boardAnchor,
          body: `Concurrent ${index}`,
          expectedRevisionId: revision,
        }),
      ),
    );
    assert.deepEqual(
      results.map((result) => result.status),
      Array.from({ length: 8 }, () => 201),
      JSON.stringify(results),
    );
    const plain = await request(`/api/artifacts/${design}/comments`, owner);
    assert.equal(plain.status, 200, JSON.stringify(plain));
    assert.equal(plain.json.comments!.length, 8);
  },
);

test("eight concurrent resolves on one document all succeed and a plain request answers", { skip: SKIP }, async () => {
  const artifact = await seedDoc();
  const revision = await currentRevisionOf(artifact);
  const ids: string[] = [];
  for (let index = 0; index < 8; index += 1) {
    const created = await request(`/api/artifacts/${artifact}/comments`, owner, "POST", {
      anchor,
      body: `Resolve ${index}`,
      expectedRevisionId: revision,
    });
    assert.equal(created.status, 201, JSON.stringify(created));
    ids.push(created.json.id!);
  }
  const results = await Promise.all(
    ids.map((id) => request(`/api/artifacts/${artifact}/comments/${id}/resolve`, owner, "POST", {})),
  );
  assert.deepEqual(
    results.map((result) => result.status),
    Array.from({ length: 8 }, () => 200),
    JSON.stringify(results),
  );
  const plain = await request(`/api/artifacts/${artifact}/comments`, owner);
  assert.equal(plain.status, 200, JSON.stringify(plain));
  assert.equal(plain.json.comments!.filter((row) => row.resolvedAt !== null).length, 8);
});

test(
  "a stale expectedSeq on a Doc comment conflicts instead of storing an anchor against another draft",
  { skip: SKIP },
  async () => {
    const artifact = await seedDoc();
    const revision = await currentRevisionOf(artifact);
    const documentPath = `/api/artifacts/${artifact}/document`;
    const before = await request(documentPath, owner);
    assert.equal(before.json.seq, 0);
    await changeDocSource(artifact, "Old source changed.");
    const after = await request(documentPath, owner);
    assert.equal(after.json.seq, 1, "the draft advanced while the anchor was in flight");
    const response = await request(`/api/artifacts/${artifact}/comments`, owner, "POST", {
      anchor,
      body: "Stale anchor",
      expectedRevisionId: revision,
      expectedSeq: 0,
    });
    assert.deepEqual(response, { status: 409, json: { error: "revision_conflict" } });
    const listed = await request(`/api/artifacts/${artifact}/comments`, owner);
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.json.comments, []);
  },
);
