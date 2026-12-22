import assert from "node:assert/strict";
import { test } from "node:test";

import { Hono } from "hono";

import { artifactDetailSchema } from "@artiflow/contracts/artifacts";
import { artifacts, artifactRevisions, artifactShares } from "../apps/api/src/adapters/postgres/db/artifact-schema.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { createLibraryApp, type LibraryOptions } from "../apps/api/src/routes/library.ts";
import { artifactRoleOf } from "../apps/dashboard/src/lib/editor-api.ts";

const OWNER = "user-owner";
const READER = "user-reader";
const ID = "11111111-1111-4111-8111-111111111111";
const REV = "55555555-5555-4555-8555-555555555555";
const ORIGIN = "http://localhost";
const JSONH = { origin: ORIGIN, "content-type": "application/json" };

type Held = { ownerId: string; shared: boolean; deletedAt: Date | null; ops: string[]; role?: string };

const DETAIL_READ = "read:artifactRevisions+artifacts";
const ACCESS_READ = "read:artifactRevisions+artifactShares+artifacts";

const held = (patch: Partial<Held> = {}): Held => ({
  ownerId: OWNER,
  shared: false,
  deletedAt: null,
  ops: [],
  ...patch,
});

const NAMES = new Map<unknown, string>([
  [artifacts, "artifacts"],
  [artifactRevisions, "artifactRevisions"],
  [artifactShares, "artifactShares"],
]);

const tableName = (table: unknown, operation: string): string => {
  const name = NAMES.get(table);
  if (name === undefined) throw new Error(`an unexpected table reached ${operation}`);
  return name;
};

const detailRow = (owner: Held) => ({
  id: ID,
  ownerId: owner.ownerId,
  title: "Landing page",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-02T00:00:00.000Z"),
  observedSizeBytes: 12,
  currentRevisionId: REV,
  kind: "canvas",
  revisionId: REV,
  revisionNumber: 1,
  sha256: "a".repeat(64),
  sizeBytes: 12,
  storageKey: "revisions/one",
  revisionCount: 1,
});

const readable = (owner: Held, viewer: string): boolean =>
  owner.deletedAt === null && (owner.ownerId === viewer || owner.shared);

const rowsFor = (owner: Held, viewer: string, tables: ReadonlySet<string>): unknown[] => {
  if (tables.has("artifactShares") && tables.has("artifactRevisions") && tables.has("artifacts"))
    return readable(owner, viewer)
      ? [
          {
            id: ID,
            ownerId: owner.ownerId,
            kind: "canvas",
            title: "Landing page",
            revisionId: REV,
            revisionNumber: 1,
            storageKey: "revisions/one",
            sha256: "a".repeat(64),
            publishedSeq: 1,
            access: owner.ownerId === viewer ? "owner" : (owner.role ?? "viewer"),
          },
        ]
      : [];
  if (tables.has("artifactRevisions") && tables.has("artifacts"))
    return readable(owner, viewer) ? [detailRow(owner)] : [];
  if (tables.has("artifacts")) return owner.ownerId === viewer && owner.deletedAt === null ? [{ id: ID }] : [];
  return [];
};

type Query = Promise<unknown[]> & {
  from: (table: unknown) => Query;
  leftJoin: (table: unknown) => Query;
  innerJoin: (table: unknown) => Query;
  where: () => Query;
  orderBy: () => Query;
  limit: () => Query;
};

const selectChain = (owner: Held, viewer: string): Query => {
  const tables = new Set<string>();
  const query = Object.assign(
    Promise.resolve().then(() => {
      owner.ops.push(`read:${[...tables].sort().join("+")}`);
      return rowsFor(owner, viewer, tables);
    }),
    {
      from: (table: unknown) => {
        tables.add(tableName(table, "from"));
        return query;
      },
      leftJoin: (table: unknown) => {
        tables.add(tableName(table, "leftJoin"));
        return query;
      },
      innerJoin: (table: unknown) => {
        tables.add(tableName(table, "innerJoin"));
        return query;
      },
      where: () => query,
      orderBy: () => {
        owner.ops.push("orderBy");
        return query;
      },
      limit: () => {
        owner.ops.push("limit");
        return query;
      },
    },
  ) as unknown as Query;
  return query;
};

const fakeDb = (owner: Held, viewer: string): Database => {
  const db = {
    select: () => selectChain(owner, viewer),
    update: () => {
      throw new Error("a read updated a row");
    },
    insert: () => {
      throw new Error("a read inserted a row");
    },
    delete: () => {
      throw new Error("a read deleted a row");
    },
    execute: () => {
      throw new Error("a read ran raw SQL");
    },
    transaction: async (run: (tx: unknown) => Promise<unknown>) => run(db),
  };
  return { db } as unknown as Database;
};

const session = (userId: string): LibraryOptions["auth"] =>
  ({
    api: {
      getSession: async () => ({ user: { id: userId }, session: { id: `session-${userId}` } }),
    },
  }) as unknown as LibraryOptions["auth"];

type Wiring = { userId?: string; deletion?: boolean; held?: Held };

const harness = (wiring: Wiring = {}) => {
  const owner = wiring.held ?? held();
  const userId = wiring.userId ?? OWNER;
  const app = new Hono();
  app.route(
    "/",
    createLibraryApp({
      database: fakeDb(owner, userId),
      auth: session(userId),
      store: memoryStore().store,
      publicOrigin: ORIGIN,
      ...(wiring.deletion === false ? {} : { deletion: { publicOrigin: ORIGIN } }),
    }),
  );
  const at = async (method: string, path: string): Promise<{ status: number; text: string; json: unknown }> => {
    const response = await app.request(path, {
      method,
      headers: method === "GET" ? { cookie: "session=x" } : { ...JSONH, cookie: "session=x" },
      ...(method === "GET" ? {} : { body: "{}" }),
    });
    const text = await response.text();
    return { status: response.status, text, json: text.startsWith("{") ? JSON.parse(text) : null };
  };
  return { at, owner };
};

const capabilitiesOf = (reply: { status: number; json: unknown }) => {
  const parsed = artifactDetailSchema.parse(reply.json);
  return parsed.capabilities;
};

const canEditOf = (reply: { status: number; json: unknown }): boolean | undefined =>
  artifactDetailSchema.parse(reply.json).canEdit;

test("B1 the owner's design reports Share and Delete from its own detail", async () => {
  const { at, owner } = harness();
  const reply = await at("GET", `/api/artifacts/${ID}`);
  assert.equal(reply.status, 200);
  assert.deepEqual(capabilitiesOf(reply), { share: true, delete: true });
  assert.equal(canEditOf(reply), true, "the owner is told the design can be edited");
  assert.deepEqual(
    owner.ops,
    [DETAIL_READ, ACCESS_READ],
    "the detail is one read, and the same row answers what this person may do, with no listing, ordering or page cut",
  );
});

test("B2 a reader of the same design is granted neither capability", async () => {
  const { at } = harness({ userId: READER, held: held({ shared: true }) });
  const reply = await at("GET", `/api/artifacts/${ID}`);
  assert.equal(reply.status, 200, "the reader keeps reading a design shared with them");
  assert.deepEqual(capabilitiesOf(reply), { share: false, delete: false });
  assert.equal(canEditOf(reply), false, "a reader only reads");
});

test("B2b a granted editor is told the design can be edited, and keeps no owner capability", async () => {
  const { at } = harness({ userId: READER, held: held({ shared: true, role: "editor" }) });
  const reply = await at("GET", `/api/artifacts/${ID}`);
  assert.equal(reply.status, 200);
  assert.equal(canEditOf(reply), true, "the write rule, not the listing, decides the editor");
  assert.deepEqual(capabilitiesOf(reply), { share: false, delete: false });
});

test("B3 Delete is only reported where the delete route exists", async () => {
  const { at } = harness({ deletion: false });
  const reply = await at("GET", `/api/artifacts/${ID}`);
  assert.deepEqual(capabilitiesOf(reply), { share: true, delete: false });
});

test("B4 the server still refuses a delete the interface should never have offered", async () => {
  const { at, owner } = harness({ userId: READER, held: held({ shared: true }) });
  const detail = await at("GET", `/api/artifacts/${ID}`);
  assert.deepEqual(capabilitiesOf(detail), { share: false, delete: false }, "the interface is told to hide Delete");
  const removed = await at("DELETE", `/api/artifacts/${ID}`);
  assert.deepEqual([removed.status, removed.json], [404, { error: "not_found" }], "and the delete is refused anyway");
  assert.deepEqual(owner.ops, [DETAIL_READ, ACCESS_READ, "read:artifacts"], "only ownership was checked");
  assert.equal(owner.deletedAt, null, "nothing was deleted");
});

test("B5 a foreign, a deleted and a missing design answer one refusal", async () => {
  const foreign = harness({ userId: READER, held: held({ ownerId: "user-someone-else" }) });
  const deleted = harness({ held: held({ deletedAt: new Date("2026-01-01T00:00:00.000Z") }) });
  const replies = [await foreign.at("GET", `/api/artifacts/${ID}`), await deleted.at("GET", `/api/artifacts/${ID}`)];
  assert.deepEqual(
    replies.map((reply) => [reply.status, reply.json]),
    [
      [404, { error: "not_found" }],
      [404, { error: "not_found" }],
    ],
  );
  assert.equal(foreign.owner.deletedAt, null, "a refusal of a foreign design stored nothing");
  assert.deepEqual(
    deleted.owner.ops,
    ["read:artifactRevisions+artifacts"],
    "a deleted design is read once and refused",
  );
});

test("B6 the contract tolerates a detail without capabilities and refuses half of one", () => {
  const wire = {
    id: ID,
    title: "Landing page",
    kind: "canvas",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    observedSizeBytes: 12,
    revision: null,
  };
  assert.equal(artifactDetailSchema.safeParse(wire).success, true, "a detail with no capabilities is still a detail");
  assert.deepEqual(artifactDetailSchema.parse({ ...wire, capabilities: { share: true, delete: false } }).capabilities, {
    share: true,
    delete: false,
  });
  for (const malformed of [{ share: true }, { delete: true }, { share: "yes", delete: true }, null])
    assert.equal(
      artifactDetailSchema.safeParse({ ...wire, capabilities: malformed }).success,
      false,
      `capabilities ${JSON.stringify(malformed)} is not a capability`,
    );
});

test("B7 the detail reports the role of the caller", async () => {
  const owner = await harness().at("GET", `/api/artifacts/${ID}`);
  assert.equal(artifactDetailSchema.parse(owner.json).access, "owner");
  const editor = await harness({ userId: READER, held: held({ shared: true, role: "editor" }) }).at(
    "GET",
    `/api/artifacts/${ID}`,
  );
  assert.equal(artifactDetailSchema.parse(editor.json).access, "editor");
  const commenter = await harness({ userId: READER, held: held({ shared: true, role: "commenter" }) }).at(
    "GET",
    `/api/artifacts/${ID}`,
  );
  assert.equal(artifactDetailSchema.parse(commenter.json).access, "commenter");
  const reader = await harness({ userId: READER, held: held({ shared: true, role: "reader" }) }).at(
    "GET",
    `/api/artifacts/${ID}`,
  );
  assert.equal(artifactDetailSchema.parse(reader.json).access, "reader");
  const legacy = await harness({ userId: READER, held: held({ shared: true, role: "viewer" }) }).at(
    "GET",
    `/api/artifacts/${ID}`,
  );
  assert.equal(artifactDetailSchema.parse(legacy.json).access, "reader", "an unknown old role reads as reader");
});

test("B8 the dashboard role falls back when the detail does not carry access", () => {
  const base = { id: ID, revision: null };
  assert.equal(artifactRoleOf({ ...base, capabilities: { share: true, delete: false }, canEdit: false }), "owner");
  assert.equal(artifactRoleOf({ ...base, capabilities: { share: false, delete: false }, canEdit: true }), "editor");
  assert.equal(artifactRoleOf({ ...base, canEdit: false }), "reader");
  assert.equal(
    artifactRoleOf({ ...base, access: "commenter", capabilities: { share: true, delete: true } }),
    "commenter",
  );
});
