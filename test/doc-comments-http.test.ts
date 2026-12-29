import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { Hono } from "hono";

import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import {
  artifactComments,
  artifactRevisions,
  artifacts,
  artifactShares,
  documentDrafts,
  documentTabs,
} from "../apps/api/src/adapters/postgres/db/artifact-schema.ts";
import { user } from "../apps/api/src/adapters/postgres/db/schema.ts";
import { createCommentsApp } from "../apps/api/src/routes/comments.ts";
import type { DocumentStore, DraftRecord } from "../apps/api/src/application/documents/service.ts";
import { applyDocDocumentBatch, type DocAnchor, type DocDocumentOperation } from "@artiflow/domain/doc-operations";
import type { DocState } from "@artiflow/domain/doc";
import { memoryStore } from "./helpers/storage-fakes.ts";

const artifactId = "11111111-1111-4111-8111-111111111111";
const ownerId = "22222222-2222-4222-8222-222222222222";
const anaId = "33333333-3333-4333-8333-333333333333";
const luisId = "44444444-4444-4444-8444-444444444444";
const readerId = "55555555-5555-4555-8555-555555555555";
const origin = "https://app.test";
const now = new Date("2026-12-20T12:00:00.000Z");

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const nodes = {
  paragraph: nodeIdOf(1),
  paragraph2: nodeIdOf(2),
  table: nodeIdOf(3),
  row1: nodeIdOf(4),
  header: nodeIdOf(5),
  row2: nodeIdOf(6),
  price: nodeIdOf(7),
  row3: nodeIdOf(8),
  note: nodeIdOf(9),
  image: nodeIdOf(10),
  headerP: nodeIdOf(11),
  priceP: nodeIdOf(12),
  noteP: nodeIdOf(13),
};

const docState = (): DocState => ({
  formatVersion: 2,
  kind: "doc",
  doc: {
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "paragraph",
        attrs: { nodeId: nodes.paragraph },
        content: [{ type: "text", text: "Una palabra y otra palabra." }],
      },
      {
        type: "paragraph",
        attrs: { nodeId: nodes.paragraph2 },
        content: [{ type: "text", text: "Otro texto distinto." }],
      },
      {
        type: "table",
        attrs: { nodeId: nodes.table, columns: [{ key: "price", label: "Price", type: "text", formula: null }] },
        content: [
          {
            type: "tableRow",
            attrs: { nodeId: nodes.row1 },
            content: [
              {
                type: "tableHeader",
                attrs: { nodeId: nodes.header },
                content: [
                  { type: "paragraph", attrs: { nodeId: nodes.headerP }, content: [{ type: "text", text: "Price" }] },
                ],
              },
            ],
          },
          {
            type: "tableRow",
            attrs: { nodeId: nodes.row2 },
            content: [
              {
                type: "tableCell",
                attrs: { nodeId: nodes.price },
                content: [
                  { type: "paragraph", attrs: { nodeId: nodes.priceP }, content: [{ type: "text", text: "$15.000" }] },
                ],
              },
            ],
          },
          {
            type: "tableRow",
            attrs: { nodeId: nodes.row3 },
            content: [
              {
                type: "tableCell",
                attrs: { nodeId: nodes.note },
                content: [
                  { type: "paragraph", attrs: { nodeId: nodes.noteP }, content: [{ type: "text", text: "Note" }] },
                ],
              },
            ],
          },
        ],
      },
      {
        type: "image",
        attrs: {
          nodeId: nodes.image,
          kind: "asset",
          sha256: "b".repeat(64),
          alt: "Cafeteria",
          caption: null,
          width: 640,
          alignment: null,
        },
      },
    ],
  },
});

type CommentRow = {
  id: string;
  artifactId: string;
  authorId: string;
  authorName: string | null;
  authorImage: string | null;
  parentId: string | null;
  anchor: unknown;
  tabId: string | null;
  revisionId: string | null;
  resolvedBy: string | null;
  assigneeId: string | null;
  body: string;
  mentions: unknown;
  reactions: unknown;
  readBy: unknown;
  editedAt: Date | null;
  resolvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

type DraftRow = {
  artifactId: string;
  tabId: string;
  seq: number;
  formatVersion: number;
  state: unknown;
  anchors: DocAnchor[];
  anchorMap: Record<string, string[]>;
  protectedNodes: string[];
  updatedByUserId: string;
  updatedAt: Date;
};

type World = {
  ownerId: string;
  shares: Map<string, "reader" | "editor" | "commenter">;
  users: Map<string, { id: string; name: string; image: string | null; status: string; banned: boolean }>;
  drafts: DraftRow[];
  comments: CommentRow[];
  currentUser: string;
  clock: number;
};

const userOf = (id: string, name: string) => ({ id, name, image: null, status: "active", banned: false });

const worldOf = (): World => ({
  ownerId,
  shares: new Map([
    [anaId, "commenter"],
    [readerId, "reader"],
  ]),
  users: new Map(
    [userOf(ownerId, "Owner"), userOf(anaId, "Ana"), userOf(luisId, "Luis"), userOf(readerId, "Reader")].map(
      (entry) => [entry.id, entry],
    ),
  ),
  drafts: [
    {
      artifactId,
      tabId: "main",
      seq: 2,
      formatVersion: 2,
      state: docState(),
      anchors: [],
      anchorMap: {},
      protectedNodes: [],
      updatedByUserId: ownerId,
      updatedAt: now,
    },
  ],
  comments: [],
  currentUser: ownerId,
  clock: now.getTime(),
});

const boundValues = (clause: unknown): string[] => {
  const found: string[] = [];
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const value = (node as { value?: unknown }).value;
    if (typeof value === "string") found.push(value);
    else if (Array.isArray(value)) for (const entry of value) if (typeof entry === "string") found.push(entry);
    for (const child of (node as { queryChunks?: readonly unknown[] }).queryChunks ?? []) walk(child);
  };
  walk(clause);
  return found;
};

type SelectNode = Promise<unknown[]> & {
  leftJoin: (joined: unknown) => SelectNode;
  innerJoin: (joined: unknown) => SelectNode;
  where: (clause?: unknown) => SelectNode;
  orderBy: () => SelectNode;
  limit: () => SelectNode;
  for: () => SelectNode;
  $dynamic: () => SelectNode;
};

function fakeDatabase(world: World) {
  const clamp = <T>(value: T): T => value;
  const updateComment = (bound: string[], values: Record<string, unknown>): number => {
    const id = bound.find((value) => world.comments.some((row) => row.id === value));
    const row = id === undefined ? undefined : world.comments.find((entry) => entry.id === id);
    if (row === undefined) return 0;
    for (const [key, value] of Object.entries(values)) {
      if (key === "updatedAt") row.updatedAt = new Date(world.clock);
      else if (key === "editedAt") row.editedAt = new Date(world.clock);
      else if (key === "resolvedAt") row.resolvedAt = value === null ? null : new Date(world.clock);
      else (row as Record<string, unknown>)[key] = value;
    }
    return 1;
  };
  const updateDraft = (bound: string[], values: Record<string, unknown>): number => {
    const draft = world.drafts.find((entry) => bound.includes(entry.artifactId) && bound.includes(entry.tabId));
    if (draft === undefined) return 0;
    if (values.anchors !== undefined) draft.anchors = clamp(values.anchors as DocAnchor[]);
    if (values.anchorMap !== undefined) draft.anchorMap = clamp(values.anchorMap as Record<string, string[]>);
    if (values.seq !== undefined) draft.seq = clamp(values.seq as number);
    if (values.state !== undefined) draft.state = clamp(values.state);
    return 1;
  };
  const select = () => ({
    from: (table: unknown): SelectNode => {
      const joins = new Set<unknown>();
      let bound: readonly string[] = [];
      const read = (): unknown[] => {
        if (table === artifacts && joins.has(artifactShares)) {
          const role = world.currentUser === world.ownerId ? "owner" : world.shares.get(world.currentUser);
          if (role === undefined) return [];
          return [
            {
              id: artifactId,
              ownerId: world.ownerId,
              kind: "doc",
              deletedAt: null,
              access: role,
            },
          ];
        }
        if (table === artifacts && joins.has(artifactRevisions))
          return [{ id: randomUUID(), storageKey: "unused", sha256: "unused" }];
        if (table === artifactRevisions) return [{ id: randomUUID() }];
        if (table === artifactShares)
          return [...world.shares].map(([userId, role]) => ({ userId, sharedWithUserId: userId, role }));
        if (table === documentTabs)
          return world.drafts.map((draft) => ({
            artifactId,
            tabId: draft.tabId,
            name: draft.tabId,
            position: 0,
            publishedSeq: 0,
            currentRevisionId: null,
            revisionId: null,
          }));
        if (table === artifactComments)
          return world.comments.map((row) => ({
            ...row,
            authorName: world.users.get(row.authorId)?.name ?? null,
            authorImage: world.users.get(row.authorId)?.image ?? null,
          }));
        if (table === user) {
          const ids = world.users.size === 0 ? [] : [...world.users.keys()].filter((id) => bound.includes(id));
          return ids.flatMap((id) => {
            const entry = world.users.get(id);
            return entry === undefined ? [] : [entry];
          });
        }
        if (table === documentDrafts)
          return world.drafts.map((row) => ({
            tabId: row.tabId,
            seq: row.seq,
            formatVersion: row.formatVersion,
            state: row.state,
            anchors: row.anchors,
            anchorMap: row.anchorMap,
            protectedNodes: row.protectedNodes,
          }));
        return [];
      };
      const node: SelectNode = Object.assign(Promise.resolve().then(read), {
        leftJoin: (joined: unknown) => {
          joins.add(joined);
          return node;
        },
        innerJoin: (joined: unknown) => {
          joins.add(joined);
          return node;
        },
        where: (clause?: unknown) => {
          bound = boundValues(clause);
          return node;
        },
        orderBy: () => node,
        limit: () => node,
        for: () => node,
        $dynamic: () => node,
      });
      return node;
    },
  });
  const insert = (table: unknown) => ({
    values: (values: Record<string, unknown>) => ({
      returning: (): Promise<unknown[]> => {
        if (table === artifactComments) {
          const id = randomUUID();
          world.comments.push({
            id,
            artifactId: String(values.artifactId),
            authorId: String(values.authorId),
            authorName: world.users.get(String(values.authorId))?.name ?? null,
            authorImage: null,
            parentId: (values.parentId as string | null) ?? null,
            anchor: values.anchor ?? null,
            tabId: (values.tabId as string | null) ?? null,
            revisionId: (values.revisionId as string | null) ?? null,
            resolvedBy: null,
            assigneeId: (values.assigneeId as string | null) ?? null,
            body: String(values.body),
            mentions: values.mentions ?? [],
            reactions: values.reactions ?? [],
            readBy: values.readBy ?? [],
            editedAt: null,
            resolvedAt: null,
            createdAt: now,
            updatedAt: now,
          });
          return Promise.resolve([{ id }]);
        }
        return Promise.resolve([]);
      },
    }),
  });
  const update = (table: unknown) => ({
    set: (values: Record<string, unknown>) => ({
      where: (clause?: unknown): Promise<unknown[]> & { returning: () => Promise<unknown[]> } => {
        const bound = boundValues(clause);
        const run = (): Promise<unknown[]> => {
          if (table === artifactComments) updateComment(bound, values);
          if (table === documentDrafts) updateDraft(bound, values);
          return Promise.resolve([]);
        };
        const promise = run() as Promise<unknown[]> & { returning: () => Promise<unknown[]> };
        promise.returning = () => run();
        return promise;
      },
    }),
  });
  const del = (table: unknown) => ({
    where: (clause?: unknown) => {
      if (table === artifactComments) {
        const bound = boundValues(clause);
        const id = bound.find((value) => world.comments.some((row) => row.id === value));
        if (id !== undefined) {
          world.comments = world.comments.filter((row) => row.id !== id && row.parentId !== id);
        }
      }
      return Promise.resolve([]);
    },
  });
  const db = {
    select,
    insert,
    update,
    delete: del,
    execute: async () => ({ rows: [{ now: new Date(world.clock) }] }),
    transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      world.clock += 1000;
      return run(db);
    },
  };
  return db as unknown as Database["db"];
}

const storeOf = (world: World): DocumentStore => ({
  async readArtifact(id) {
    if (id !== artifactId) return null;
    return {
      artifactId,
      kind: "doc",
      publishedSeq: 0,
      currentRevisionId: null,
      revisionCount: 1,
      latestSnapshot: null,
    };
  },
  async readTabs() {
    return world.drafts.map((draft, position) => ({
      artifactId,
      tabId: draft.tabId,
      name: draft.tabId,
      position,
      publishedSeq: 0,
      currentRevisionId: null,
    }));
  },
  async readDraft(id, tabId) {
    if (id !== artifactId) return null;
    const draft = world.drafts.find((entry) => entry.tabId === (tabId ?? "main"));
    if (draft === undefined) return null;
    return {
      artifactId,
      tabId: draft.tabId,
      seq: draft.seq,
      formatVersion: draft.formatVersion,
      state: draft.state,
      updatedByUserId: draft.updatedByUserId,
      updatedAt: draft.updatedAt,
    } as DraftRecord;
  },
  async insertDraftIfAbsent(record) {
    return record;
  },
  async readOperation() {
    return null;
  },
  async readSnapshotAtOrBefore() {
    return null;
  },
  async readAppliedOperations() {
    return [];
  },
  async commitOperation() {
    return { committed: false };
  },
  async commitSnapshot() {
    return { committed: false, revisionId: null, revisionNumber: null };
  },
});

const appFor = (world: World): Hono => {
  const app = new Hono();
  app.route(
    "/",
    createCommentsApp({
      database: { db: fakeDatabase(world) } as unknown as Database,
      auth: { api: { getSession: async () => ({ user: { id: world.currentUser } }) } } as never,
      store: memoryStore().store,
      publicOrigin: origin,
      principal: true,
      documentStore: storeOf(world),
    }),
  );
  return app;
};

const headersFor = (userId: string) => ({
  "x-artiflow-principal": JSON.stringify({ userId, scopes: [] }),
  "content-type": "application/json",
  origin,
});

const call = async (world: World, userId: string, method: string, path: string, body?: unknown): Promise<Response> => {
  world.currentUser = userId;
  return appFor(world).request(`/api/artifacts/${artifactId}/comments${path}`, {
    method,
    headers: headersFor(userId),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
};

const textAnchor = (start: number, end: number, quotedText: string) => ({
  kind: "doc" as const,
  tabId: "main",
  nodeId: nodes.paragraph,
  targetKind: "text" as const,
  start,
  end,
  quotedText,
});

const applyToDraft = (world: World, operations: DocDocumentOperation[]): void => {
  const draft = world.drafts[0]!;
  const outcome = applyDocDocumentBatch({
    artifactId,
    tabs: [{ tabId: "main", state: draft.state as DocState, seq: draft.seq, anchors: draft.anchors }],
    operations,
  });
  assert.equal(outcome.ok, true, outcome.ok ? "" : JSON.stringify(outcome.error));
  if (!outcome.ok) throw new Error("operation failed");
  const tab = outcome.value.tabs[0]!;
  draft.state = tab.state;
  draft.anchors = tab.anchors;
  draft.anchorMap = tab.anchorMap;
  draft.seq = tab.seq;
};

test("doc text thread resolves repeated text, mentions, replies, reactions, edits and read state", async () => {
  const world = worldOf();
  const created = await call(world, ownerId, "POST", "", {
    anchor: textAnchor(19, 26, "palabra"),
    body: `Hola @[Ana](mention:${anaId})`,
    mentionIds: [anaId],
  });
  assert.equal(created.status, 201, await created.clone().text());
  const createdBody = (await created.json()) as { id: string };
  const threadId = createdBody.id;
  assert.equal(world.drafts[0]!.anchors.length, 1);
  assert.deepEqual(world.drafts[0]!.anchors[0]?.target, { kind: "text", nodeId: nodes.paragraph, start: 19, end: 26 });
  assert.equal(world.comments[0]?.tabId, null);

  const reply = await call(world, anaId, "POST", "", { parentId: threadId, body: "Respuesta de Ana" });
  assert.equal(reply.status, 201);

  const listed = await call(world, ownerId, "GET", "?tab=main");
  assert.equal(listed.status, 200);
  const list = (await listed.json()) as {
    canComment: boolean;
    comments: Array<{
      id: string;
      anchor: { kind: string; start: number; end: number; quotedText: string; tabId: string };
      orphaned?: boolean;
      mentions: Array<{ id: string; name: string }>;
      reactions: Array<{ emoji: string; count: number; reacted: boolean }>;
      editedAt: string | null;
      read: boolean;
      unread: boolean;
      replies: Array<{ body: string; read: boolean }>;
    }>;
  };
  assert.equal(list.canComment, true);
  assert.equal(list.comments.length, 1);
  assert.equal(list.comments[0]?.anchor.kind, "doc");
  assert.equal(list.comments[0]?.anchor.start, 19);
  assert.equal(list.comments[0]?.anchor.quotedText, "palabra");
  assert.equal(list.comments[0]?.orphaned, false);
  assert.deepEqual(
    list.comments[0]?.mentions.map((entry) => entry.id),
    [anaId],
  );
  assert.equal(list.comments[0]?.replies[0]?.body, "Respuesta de Ana");
  assert.equal(list.comments[0]?.unread, true);
  assert.equal(list.comments[0]?.read, false);

  const reacted = await call(world, ownerId, "POST", `/${threadId}/reactions`, { emoji: "👍" });
  assert.equal(reacted.status, 200);
  assert.deepEqual(await reacted.json(), { id: threadId, reactions: [{ emoji: "👍", count: 1, reacted: true }] });
  const reactedAgain = await call(world, anaId, "POST", `/${threadId}/reactions`, { emoji: "👍" });
  const again = (await reactedAgain.json()) as { reactions: Array<{ count: number; reacted: boolean }> };
  assert.equal(again.reactions[0]?.count, 2);
  assert.equal(again.reactions[0]?.reacted, true);

  const edited = await call(world, ownerId, "PATCH", `/${threadId}`, { body: "Editado por Owner" });
  assert.equal(edited.status, 200);
  assert.deepEqual(world.comments[0]?.mentions, []);
  const rementioned = await call(world, ownerId, "PATCH", `/${threadId}`, {
    body: `Editado @[Ana](mention:${anaId})`,
  });
  assert.equal(rementioned.status, 200);
  assert.deepEqual(world.comments[0]?.mentions, [anaId]);
  const unknownMention = await call(world, ownerId, "PATCH", `/${threadId}`, {
    body: "@[Nadie](mention:99999999-9999-4999-8999-999999999999)",
  });
  assert.equal(unknownMention.status, 400);
  const forbiddenEdit = await call(world, anaId, "PATCH", `/${threadId}`, { body: "No permitido" });
  assert.equal(forbiddenEdit.status, 403);
  const participants = await call(world, readerId, "GET", "/participants");
  assert.equal(participants.status, 200);
  const participantIds = ((await participants.json()) as { users: Array<{ id: string }> }).users.map((u) => u.id);
  assert.deepEqual(participantIds, [anaId, ownerId, readerId]);

  const assigned = await call(world, ownerId, "POST", `/${threadId}/assign`, { assigneeId: anaId });
  assert.equal(assigned.status, 200);
  const marked = await call(world, ownerId, "POST", `/${threadId}/read`);
  assert.equal(marked.status, 200);
  const after = await call(world, ownerId, "GET", "?tab=main");
  const afterList = (await after.json()) as {
    comments: Array<{
      read: boolean;
      unread: boolean;
      editedAt: string | null;
      assignee: { id: string } | null;
      reactions: Array<{ emoji: string; count: number; reacted: boolean }>;
      replies: Array<{ read: boolean }>;
    }>;
  };
  assert.equal(afterList.comments[0]?.read, true);
  assert.equal(afterList.comments[0]?.unread, false);
  assert.equal(afterList.comments[0]?.assignee?.id, anaId);
  assert.equal(afterList.comments[0]?.reactions[0]?.reacted, true);
  assert.ok(afterList.comments[0]?.editedAt);
  assert.equal(afterList.comments[0]?.replies[0]?.read, true);

  const laterEdit = await call(world, ownerId, "PATCH", `/${threadId}`, { body: "Actividad posterior" });
  assert.equal(laterEdit.status, 200);
  const afterEdit = (await (await call(world, ownerId, "GET", "?tab=main")).json()) as {
    comments: Array<{ read: boolean; unread: boolean }>;
  };
  assert.equal(afterEdit.comments[0]?.read, false);
  assert.equal(afterEdit.comments[0]?.unread, true);
});

test("doc anchors shift with text edits, follow moved cells and survive repeated text", async () => {
  const world = worldOf();
  const second = (await (
    await call(world, ownerId, "POST", "", {
      anchor: textAnchor(19, 26, "palabra"),
      body: "segunda",
    })
  ).json()) as { id: string };
  const first = (await (
    await call(world, ownerId, "POST", "", {
      anchor: textAnchor(4, 11, "palabra"),
      body: "primera",
    })
  ).json()) as { id: string };
  assert.equal(world.drafts[0]!.anchors.length, 2);
  applyToDraft(world, [
    {
      kind: "tab_batch",
      tabId: "main",
      baseSeq: 2,
      operations: [
        {
          op: "replace_range",
          target: { nodeId: nodes.paragraph },
          start: 0,
          end: 3,
          content: [{ type: "text", text: "UNA" }],
        },
      ],
    },
  ]);
  const listed = (await (await call(world, ownerId, "GET", "?tab=main")).json()) as {
    comments: Array<{ id: string; anchor: { start: number; end: number }; orphaned?: boolean }>;
  };
  const firstRow = listed.comments.find((entry) => entry.id === first.id);
  const secondRow = listed.comments.find((entry) => entry.id === second.id);
  assert.equal(firstRow?.anchor.start, 4);
  assert.equal(secondRow?.anchor.start, 19);
  assert.equal(firstRow?.orphaned, false);
  assert.equal(secondRow?.orphaned, false);

  const cell = await call(world, ownerId, "POST", "", {
    anchor: { kind: "doc", tabId: "main", nodeId: nodes.price, targetKind: "cell", quotedText: "$15.000" },
    body: "precio",
  });
  assert.equal(cell.status, 201);
  applyToDraft(world, [
    {
      kind: "tab_batch",
      tabId: "main",
      baseSeq: 3,
      operations: [{ op: "move_table_row", table: { nodeId: nodes.table }, row: { nodeId: nodes.row2 }, toIndex: 2 }],
    },
  ]);
  const afterMove = (await (await call(world, ownerId, "GET", "?tab=main")).json()) as {
    comments: Array<{ id: string; anchor: { nodeId: string; quotedText: string }; orphaned?: boolean }>;
  };
  const cellThread = afterMove.comments.find((entry) => entry.anchor.nodeId === nodes.price);
  assert.equal(cellThread?.anchor.quotedText, "$15.000");
  assert.equal(cellThread?.orphaned, false);
});

test("doc deleted targets keep the quote and thread and can be relinked", async () => {
  const world = worldOf();
  const made = await call(world, ownerId, "POST", "", { anchor: textAnchor(19, 26, "palabra"), body: "hilo" });
  const threadId = ((await made.json()) as { id: string }).id;
  await call(world, ownerId, "POST", "", { parentId: threadId, body: "respuesta" });
  applyToDraft(world, [
    {
      kind: "tab_batch",
      tabId: "main",
      baseSeq: 2,
      operations: [{ op: "delete_node", node: { nodeId: nodes.paragraph } }],
    },
  ]);
  assert.equal(world.drafts[0]!.anchors.length, 0);
  const orphanList = (await (await call(world, ownerId, "GET", "?tab=main")).json()) as {
    comments: Array<{ id: string; anchor: { quotedText: string }; orphaned?: boolean; replies: unknown[] }>;
  };
  assert.equal(orphanList.comments[0]?.orphaned, true);
  assert.equal(orphanList.comments[0]?.anchor.quotedText, "palabra");
  assert.equal(orphanList.comments[0]?.replies.length, 1);

  const relink = await call(world, ownerId, "POST", `/${threadId}/relink`, {
    anchor: {
      kind: "doc",
      tabId: "main",
      nodeId: nodes.paragraph2,
      targetKind: "text",
      start: 5,
      end: 10,
      quotedText: "texto",
    },
  });
  assert.equal(relink.status, 200);
  assert.equal(world.drafts[0]!.anchors.length, 1);
  assert.equal(world.drafts[0]!.anchors[0]?.id, threadId);
  const relinked = (await (await call(world, ownerId, "GET", "?tab=main")).json()) as {
    comments: Array<{ id: string; orphaned?: boolean; anchor: { nodeId: string; quotedText: string } }>;
  };
  assert.equal(relinked.comments[0]?.orphaned, false);
  assert.equal(relinked.comments[0]?.anchor.nodeId, nodes.paragraph2);
  assert.equal(relinked.comments[0]?.anchor.quotedText, "texto");
});

test("doc image region anchors normalize, list and refuse invalid geometry", async () => {
  const world = worldOf();
  const image = await call(world, ownerId, "POST", "", {
    anchor: {
      kind: "doc",
      tabId: "main",
      nodeId: nodes.image,
      targetKind: "image",
      region: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 },
      quotedText: "Cafeteria",
    },
    body: "zona",
  });
  assert.equal(image.status, 201);
  const listed = (await (await call(world, ownerId, "GET", "?tab=main")).json()) as {
    comments: Array<{ anchor: { targetKind: string; region: unknown; quotedText: string }; orphaned?: boolean }>;
  };
  assert.equal(listed.comments[0]?.anchor.targetKind, "image");
  assert.deepEqual(listed.comments[0]?.anchor.region, { x: 0.1, y: 0.2, width: 0.3, height: 0.4 });
  assert.equal(listed.comments[0]?.orphaned, false);
  const bad = await call(world, ownerId, "POST", "", {
    anchor: {
      kind: "doc",
      tabId: "main",
      nodeId: nodes.image,
      targetKind: "image",
      region: { x: 0.9, y: 0, width: 0.3, height: 0.2 },
      quotedText: "Cafeteria",
    },
    body: "mala",
  });
  assert.equal(bad.status, 400);
});

test("a thread stays read for the person who reacts or assigns, and for people who read it earlier", async () => {
  const world = worldOf();
  const made = await call(world, ownerId, "POST", "", { anchor: textAnchor(4, 11, "palabra"), body: "Hola" });
  const threadId = ((await made.json()) as { id: string }).id;
  const readFor = async (userId: string): Promise<boolean | undefined> => {
    const list = (await (await call(world, userId, "GET", "?tab=main")).json()) as {
      comments: Array<{ read: boolean }>;
    };
    return list.comments[0]?.read;
  };
  assert.equal((await call(world, anaId, "POST", `/${threadId}/read`)).status, 200);
  assert.equal(await readFor(anaId), true);

  assert.equal((await call(world, ownerId, "POST", `/${threadId}/read`)).status, 200);
  assert.equal(await readFor(anaId), true, "someone else reading the thread is not new activity");

  assert.equal((await call(world, anaId, "POST", `/${threadId}/reactions`, { emoji: "👍" })).status, 200);
  assert.equal(await readFor(anaId), true, "a person's own reaction is not new to them");
  assert.equal(await readFor(ownerId), false, "the reaction is new to the others");

  assert.equal((await call(world, ownerId, "POST", `/${threadId}/assign`, { assigneeId: anaId })).status, 200);
  assert.equal(await readFor(ownerId), false, "acting on an unread thread does not mark it read");
  assert.equal(await readFor(anaId), false, "the assignment is new to the others");
  assert.equal((await call(world, anaId, "POST", `/${threadId}/read`)).status, 200);
  assert.equal((await call(world, anaId, "POST", `/${threadId}/assign`, { assigneeId: null })).status, 200);
  assert.equal(await readFor(anaId), true, "a person's own assignment is not new to them");

  assert.equal((await call(world, ownerId, "POST", `/${threadId}/read`)).status, 200);
  assert.equal((await call(world, ownerId, "POST", `/${threadId}/resolve`)).status, 200);
  assert.equal(await readFor(ownerId), true, "a person's own resolve is not new to them");

  const attached = await call(world, ownerId, "POST", `/${threadId}/relink`, { anchor: textAnchor(19, 26, "palabra") });
  assert.equal(attached.status, 200, await attached.clone().text());
  assert.equal(await readFor(ownerId), true, "attaching a thread again is not new to the person who did it");
});

test("doc read permissions cannot be widened by mention or assignment", async () => {
  const world = worldOf();
  const beforeShares = new Map(world.shares);
  const made = await call(world, ownerId, "POST", "", {
    anchor: textAnchor(4, 11, "palabra"),
    body: `Mencion ${luisId}`,
    mentionIds: [luisId],
  });
  assert.equal(made.status, 201, await made.clone().text());
  const threadId = ((await made.json()) as { id: string }).id;
  assert.deepEqual(world.shares, beforeShares);
  const assign = await call(world, ownerId, "POST", `/${threadId}/assign`, { assigneeId: luisId });
  assert.equal(assign.status, 200);
  assert.deepEqual(world.shares, beforeShares);

  world.currentUser = luisId;
  assert.equal((await call(world, luisId, "GET", "?tab=main")).status, 404);

  const readerList = await call(world, readerId, "GET", "?tab=main");
  assert.equal(readerList.status, 200);
  const readerBody = (await readerList.json()) as { canComment: boolean; comments: unknown[] };
  assert.equal(readerBody.canComment, false);
  assert.equal(readerBody.comments.length, 1);
  const readerCreate = await call(world, readerId, "POST", "", { anchor: textAnchor(4, 11, "palabra"), body: "x" });
  assert.equal(readerCreate.status, 403);
  const readerReact = await call(world, readerId, "POST", `/${threadId}/reactions`, { emoji: "👍" });
  assert.equal(readerReact.status, 403);
  const readerAssign = await call(world, readerId, "POST", `/${threadId}/assign`, { assigneeId: readerId });
  assert.equal(readerAssign.status, 403);
  const readerRead = await call(world, readerId, "POST", `/${threadId}/read`);
  assert.equal(readerRead.status, 403);

  const stale = await call(world, ownerId, "POST", "", {
    anchor: { ...textAnchor(4, 11, "palabra"), quotedText: "otra" },
    body: "mala",
  });
  assert.equal(stale.status, 400);
  assert.deepEqual(await stale.json(), { error: "anchor_mismatch" });
});

test("doc deleting a thread removes its draft anchor atomically", async () => {
  const world = worldOf();
  const made = await call(world, ownerId, "POST", "", { anchor: textAnchor(4, 11, "palabra"), body: "borrar" });
  const threadId = ((await made.json()) as { id: string }).id;
  assert.equal(world.drafts[0]!.anchors.length, 1);
  const forbidden = await call(world, luisId, "POST", `/${threadId}/resolve`);
  assert.equal(forbidden.status, 404);
  const deleted = await call(world, ownerId, "DELETE", `/${threadId}`);
  assert.equal(deleted.status, 200);
  assert.equal(world.comments.length, 0);
  assert.equal(world.drafts[0]!.anchors.length, 0);
});

test("the people list holds the owner and everyone invited, whether or not they took part in a thread", async () => {
  const world = worldOf();
  const people = async (viewer: string) => {
    const response = await call(world, viewer, "GET", "/participants");
    assert.equal(response.status, 200);
    return ((await response.json()) as { users: Array<Record<string, unknown>> }).users;
  };

  assert.deepEqual(
    (await people(ownerId)).map((person) => person.name),
    ["Ana", "Owner", "Reader"],
  );
  for (const person of await people(readerId)) assert.deepEqual(Object.keys(person).sort(), ["id", "image", "name"]);

  world.shares.set(luisId, "editor");
  assert.deepEqual(
    (await people(anaId)).map((person) => person.name),
    ["Ana", "Luis", "Owner", "Reader"],
  );
});

test("the people list leaves out accounts without access, suspended accounts and banned accounts", async () => {
  const world = worldOf();
  const created = await call(world, anaId, "POST", "", {
    body: "Ana was here",
    anchor: { kind: "doc", tabId: "main", nodeId: nodes.price, targetKind: "cell", quotedText: "$15.000" },
  });
  assert.equal(created.status, 201, JSON.stringify(await created.clone().json()));
  world.shares.delete(anaId);
  world.shares.set(luisId, "commenter");
  const luis = world.users.get(luisId);
  const reader = world.users.get(readerId);
  assert.ok(luis !== undefined && reader !== undefined);
  luis.status = "suspended";
  reader.banned = true;
  const response = await call(world, ownerId, "GET", "/participants");
  const names = ((await response.json()) as { users: Array<{ name: string }> }).users.map((person) => person.name);
  assert.deepEqual(names, ["Owner"]);
});

test("someone without an invitation cannot read the people list", async () => {
  const response = await call(worldOf(), luisId, "GET", "/participants");
  assert.equal(response.status, 404);
});
