import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { isRedirect } from "@tanstack/react-router";

import {
  bestEffort,
  offlineNow,
  prefetchDeck,
  prefetchDocument,
  prefetchScene,
} from "../apps/dashboard/src/access/artifact-loaders.ts";

const ARTIFACT = "11111111-1111-4111-8111-111111111111";

const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");

const setOnline = (online: boolean): void => {
  Object.defineProperty(globalThis, "navigator", {
    value: { onLine: online },
    configurable: true,
  });
};

const restoreOnline = (): void => {
  if (originalNavigator === undefined) delete (globalThis as { navigator?: unknown }).navigator;
  else Object.defineProperty(globalThis, "navigator", originalNavigator);
};

const withOnline = async (online: boolean, run: () => Promise<void>): Promise<void> => {
  setOnline(online);
  try {
    await run();
  } finally {
    restoreOnline();
  }
};

const contextWith = (queryClient: Partial<QueryClient>): { queryClient: QueryClient } => ({
  queryClient: queryClient as QueryClient,
});

const USER = { id: "user-1", name: "Ada", email: "ada@example.test", image: null };

const LOADERS = readFileSync(new URL("../apps/dashboard/src/access/artifact-loaders.ts", import.meta.url), "utf8");

test("offline returns at once and sends no loader query", async () => {
  await withOnline(false, async () => {
    assert.equal(offlineNow(), true);
    const calls: string[] = [];
    const never = () => {
      calls.push("query");
      return new Promise<never>(() => {});
    };
    const context = contextWith({
      ensureQueryData: never as never,
      fetchQuery: never as never,
      prefetchQuery: never as never,
    });
    await prefetchDocument({ context, params: { artifactId: ARTIFACT } });
    await prefetchDeck({
      context,
      params: { artifactId: ARTIFACT },
      location: { search: {} },
    });
    await prefetchScene({
      context,
      params: { artifactId: ARTIFACT },
      location: { searchStr: "" },
    });
    assert.deepEqual(calls, []);
  });
});

test("a failed session read does not throw in any loader", async () => {
  await withOnline(true, async () => {
    for (const run of [
      (context: { queryClient: QueryClient }) => prefetchDocument({ context, params: { artifactId: ARTIFACT } }),
      (context: { queryClient: QueryClient }) =>
        prefetchDeck({ context, params: { artifactId: ARTIFACT }, location: { search: {} } }),
      (context: { queryClient: QueryClient }) =>
        prefetchScene({ context, params: { artifactId: ARTIFACT }, location: { searchStr: "" } }),
    ]) {
      let assetCalls = 0;
      const context = contextWith({
        ensureQueryData: (() => Promise.reject(new Error("the auth service is down"))) as never,
        fetchQuery: (() => {
          assetCalls += 1;
          return Promise.resolve({ ok: false, code: "network" });
        }) as never,
        prefetchQuery: (() => {
          assetCalls += 1;
          return Promise.resolve();
        }) as never,
      });
      await run(context);
      assert.equal(assetCalls, 0, "no artifact read follows a failed session read");
    }
  });
});

test("the shared loader helper only lets a redirect through", async () => {
  const redirect = new Response(null, { status: 307, headers: { location: "/deck/x" } });
  Object.assign(redirect, { options: { to: "/deck/$artifactId" } });
  await bestEffort(
    async () => {
      throw redirect;
    },
    () => false,
  ).catch((error: unknown) => {
    assert.equal(isRedirect(error), true);
  });
  const caught = await bestEffort(
    async () => {
      throw redirect;
    },
    () => false,
  ).then(
    () => null,
    (error: unknown) => error,
  );
  assert.equal(caught, redirect);
  await bestEffort(
    async () => {
      throw new Error("the API is down");
    },
    () => false,
  );
  await bestEffort(
    async () => {
      throw new Error("offline should never run");
    },
    () => true,
  );
});

test("the deck and canvas loaders still throw their own redirects", async () => {
  await withOnline(true, async () => {
    const published = {
      ok: true,
      value: {
        artifactId: ARTIFACT,
        revisionId: "rev-1",
        revisionNumber: 1,
        access: "view",
        scene: {
          formatVersion: 1,
          pages: [],
          frames: [{ id: "home", name: "Home", x: 0, y: 0, w: 400, h: 300, nodes: [] }],
        },
      },
    };
    const deckContext = contextWith({
      ensureQueryData: (() => Promise.resolve(USER)) as never,
      fetchQuery: (() => Promise.resolve(published)) as never,
      prefetchQuery: (() => Promise.resolve()) as never,
    });
    const deckError = await prefetchDeck({
      context: deckContext,
      params: { artifactId: ARTIFACT },
      location: { search: { frame: "missing" } },
    }).then(
      () => null,
      (error: unknown) => error,
    );
    assert.equal(isRedirect(deckError), true);
    assert.equal((deckError as { options?: { to?: string } }).options?.to, "/deck/$artifactId");

    const sceneContext = contextWith({
      ensureQueryData: (() => Promise.resolve(USER)) as never,
      fetchQuery: (() => Promise.resolve({ ok: false, code: "not_found" })) as never,
      prefetchQuery: (() => Promise.resolve()) as never,
    });
    const sceneError = await prefetchScene({
      context: sceneContext,
      params: { artifactId: ARTIFACT },
      location: { searchStr: "?present=board-a" },
    }).then(
      () => null,
      (error: unknown) => error,
    );
    assert.equal(isRedirect(sceneError), true);
    assert.equal((sceneError as { options?: { to?: string } }).options?.to, "/canvas/$artifactId");
  });
});

test("the loader module asks its own queries not to pause offline", () => {
  assert.match(LOADERS, /networkMode: "always"/);
  assert.match(LOADERS, /export async function bestEffort/);
  assert.match(LOADERS, /export async function prefetchDocument/);
  assert.match(LOADERS, /export async function prefetchDeck/);
  assert.match(LOADERS, /export async function prefetchScene/);
});
