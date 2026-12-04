import assert from "node:assert/strict";
import test from "node:test";

import { createQueryClient } from "../apps/dashboard/src/query/client.ts";
import { commentsQuery } from "../apps/dashboard/src/query/comments.ts";
import { queryKeys } from "../apps/dashboard/src/query/keys.ts";

test("an artifact prefix selects every child of that artifact and nothing of another", async () => {
  const client = createQueryClient();
  client.setQueryData(queryKeys.artifact.shares("a"), ["share-a"]);
  client.setQueryData(queryKeys.artifact.links("a"), ["link-a"]);
  client.setQueryData(queryKeys.artifact.document("a"), ["document-a"]);
  client.setQueryData(queryKeys.artifact.shares("b"), ["share-b"]);
  await client.invalidateQueries({ queryKey: queryKeys.artifact.byId("a") });
  assert.equal(client.getQueryState(queryKeys.artifact.shares("a"))?.isInvalidated, true);
  assert.equal(client.getQueryState(queryKeys.artifact.links("a"))?.isInvalidated, true);
  assert.equal(client.getQueryState(queryKeys.artifact.document("a"))?.isInvalidated, true);
  assert.equal(client.getQueryState(queryKeys.artifact.shares("b"))?.isInvalidated, false);
});

test("the auth prefix selects the session and the other auth reads", async () => {
  const client = createQueryClient();
  client.setQueryData(queryKeys.auth.session, { id: "user-1" });
  client.setQueryData(queryKeys.auth.capabilities, { emailPassword: true });
  client.setQueryData(queryKeys.artifact.shares("a"), ["share-a"]);
  await client.invalidateQueries({ queryKey: queryKeys.auth.all });
  assert.equal(client.getQueryState(queryKeys.auth.session)?.isInvalidated, true);
  assert.equal(client.getQueryState(queryKeys.auth.capabilities)?.isInvalidated, true);
  assert.equal(client.getQueryState(queryKeys.artifact.shares("a"))?.isInvalidated, false);
});

test("the library, account and admin prefixes stay inside their own domain", async () => {
  const client = createQueryClient();
  client.setQueryData(queryKeys.library.owned, ["one"]);
  client.setQueryData(queryKeys.account.sessions, ["session-1"]);
  client.setQueryData(queryKeys.admin.invitations, ["invite-1"]);
  client.setQueryData(queryKeys.admin.sso, { enabled: false });
  await client.invalidateQueries({ queryKey: queryKeys.library.all });
  await client.invalidateQueries({ queryKey: queryKeys.account.all });
  assert.equal(client.getQueryState(queryKeys.library.owned)?.isInvalidated, true);
  assert.equal(client.getQueryState(queryKeys.account.sessions)?.isInvalidated, true);
  assert.equal(client.getQueryState(queryKeys.admin.invitations)?.isInvalidated, false);
  await client.invalidateQueries({ queryKey: queryKeys.admin.all });
  assert.equal(client.getQueryState(queryKeys.admin.invitations)?.isInvalidated, true);
  assert.equal(client.getQueryState(queryKeys.admin.sso)?.isInvalidated, true);
});

test("each document tab caches its own comments and invalidating the artifact still reaches them all", async () => {
  assert.deepEqual(queryKeys.artifact.comments("a", "rev-1"), ["artifact", "a", "comments", "rev-1"]);
  assert.deepEqual(
    queryKeys.artifact.comments("a", "rev-1", "main"),
    queryKeys.artifact.comments("a", "rev-1"),
    "the main tab keeps the cache entry it had before tabs scoped comments",
  );
  assert.deepEqual(queryKeys.artifact.comments("a", "rev-1", "metrics"), [
    "artifact",
    "a",
    "comments",
    "rev-1",
    "metrics",
  ]);
  assert.deepEqual(queryKeys.artifact.comments("a"), ["artifact", "a", "comments"]);

  const client = createQueryClient();
  client.setQueryData(queryKeys.artifact.comments("a", "rev-1", "metrics"), []);
  client.setQueryData(queryKeys.artifact.comments("a", "rev-1"), []);
  await client.invalidateQueries({ queryKey: queryKeys.artifact.comments("a") });
  for (const key of [queryKeys.artifact.comments("a", "rev-1", "metrics"), queryKeys.artifact.comments("a", "rev-1")])
    assert.equal(client.getQueryState(key)?.isInvalidated, true, `the artifact prefix reaches ${key.join("/")}`);

  const original = globalThis.fetch;
  const paths: string[] = [];
  globalThis.fetch = async (input) => {
    paths.push(String(input));
    return new Response(JSON.stringify({ canComment: true, comments: [] }), { status: 200 });
  };
  try {
    const tabbed = commentsQuery("a", "rev-1", "metrics");
    const plain = commentsQuery("a", "rev-1");
    assert.deepEqual(tabbed.queryKey, queryKeys.artifact.comments("a", "rev-1", "metrics"));
    assert.equal(typeof tabbed.queryFn, "function");
    await (tabbed.queryFn as () => Promise<unknown>)();
    await (plain.queryFn as () => Promise<unknown>)();
    assert.deepEqual(
      paths,
      ["/api/artifacts/a/comments?tab=metrics", "/api/artifacts/a/comments"],
      "the tab that names the cache entry is the tab the request asks for",
    );
  } finally {
    globalThis.fetch = original;
  }
});
