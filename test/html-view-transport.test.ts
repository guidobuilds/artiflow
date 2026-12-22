import assert from "node:assert/strict";
import { test } from "node:test";

import { QueryClient } from "@tanstack/react-query";

import type { CommentList, CommentThread } from "../apps/dashboard/src/lib/comments-api.ts";
import { htmlViewTransport, type HtmlViewCommentsApi } from "../apps/dashboard/src/html/html-view-transport.ts";

const ARTIFACT = "4d1c9b2e-7a3f-4e8b-9c0d-1f2a3b4c5d6e";
const REVISION = "8e7f6a5b-4c3d-4b2a-9f1e-0d9c8b7a6f5e";

const thread = (id: string, body: string): CommentThread =>
  ({
    id,
    author: { id: "user-1", name: "Owner", image: null },
    body,
    createdAt: "2026-12-05T08:00:00.000Z",
    resolvedAt: null,
    canDelete: true,
    quotedText: "",
    parentId: null,
    anchor: { kind: "element", selector: "#cta", textHint: "", point: { x: 0.5, y: 0.5 }, viewportWidth: 1280 },
    replies: [],
    tabId: null,
  }) as unknown as CommentThread;

test("reloading the thread list after a write reaches the server even while the cached list is fresh", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
  const stored: CommentThread[] = [thread("t1", "First")];
  let listCalls = 0;
  const api: HtmlViewCommentsApi = {
    list: async () => {
      listCalls += 1;
      const value: CommentList = { canComment: true, comments: [...stored] };
      return { ok: true, value };
    },
    create: async (_id, input) => {
      stored.push(thread(`t${stored.length + 1}`, input.body));
      return { ok: true, value: "created" };
    },
    resolve: async () => ({ ok: true, value: "resolved" }),
    remove: async () => ({ ok: true, value: "deleted" }),
  };
  const transport = htmlViewTransport(client, ARTIFACT, REVISION, api);

  const first = await transport.reload!();
  assert.deepEqual(
    first.threads.map((row) => row.body),
    ["First"],
  );

  await transport.create!({
    anchor: { kind: "element", selector: "#cta", textHint: "", point: { x: 0.5, y: 0.5 }, viewportWidth: 1280 },
    body: "Second",
    expectedRevisionId: REVISION,
  });
  const second = await transport.reload!();
  assert.equal(listCalls, 2, "the reload after the write asks the server again");
  assert.deepEqual(
    second.threads.map((row) => row.body),
    ["First", "Second"],
  );
  client.clear();
});

test("a revision conflict carries the conflict code", async () => {
  const client = new QueryClient();
  const api: HtmlViewCommentsApi = {
    list: async () => ({ ok: true, value: { canComment: true, comments: [] } }),
    create: async () => ({ ok: false, error: "conflict", code: "revision_conflict", signInRequired: false }),
    resolve: async () => ({ ok: true, value: "resolved" }),
    remove: async () => ({ ok: true, value: "deleted" }),
  };
  const transport = htmlViewTransport(client, ARTIFACT, REVISION, api);
  await assert.rejects(
    transport.create!({
      anchor: { kind: "element", selector: "#cta", textHint: "", point: { x: 0.5, y: 0.5 }, viewportWidth: 1280 },
      body: "Changed",
      expectedRevisionId: REVISION,
    }),
    (error: unknown) =>
      error instanceof Error &&
      (error as { code?: string }).code === "revision_conflict" &&
      /Reload/.test(error.message),
  );
  client.clear();
});

test("a failed write surfaces the comment error instead of resolving", async () => {
  const client = new QueryClient();
  const api: HtmlViewCommentsApi = {
    list: async () => ({ ok: true, value: { canComment: true, comments: [] } }),
    create: async () => ({ ok: false, code: "forbidden" }),
    resolve: async () => ({ ok: false, code: "forbidden" }),
    remove: async () => ({ ok: false, code: "forbidden" }),
  } as unknown as HtmlViewCommentsApi;
  const transport = htmlViewTransport(client, ARTIFACT, REVISION, api);
  await assert.rejects(transport.reply!("t1", "Nope"));
  await assert.rejects(transport.remove!("t1"));
  client.clear();
});
