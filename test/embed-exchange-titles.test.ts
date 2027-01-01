import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import type { EmbedSessions } from "../apps/api/src/application/embed-sessions.ts";
import { createEmbedApp } from "../apps/api/src/routes/embed.ts";
import { EMBED_TIMEOUT_ERROR, ViewerEmbed, type ViewerEmbedHost } from "../plugins/opencode/src/panel/viewer-embed.ts";

const ARTIFACT_ID = "11111111-1111-1111-1111-111111111111";
const CODE = "C".repeat(43);
const BASE = "https://a.example";
const EXCHANGE_URL = `${BASE}/api/viewer/exchange`;

const sessions: EmbedSessions = {
  async mint() {
    return CODE;
  },
  async exchange() {
    return null;
  },
  async resolve() {
    return null;
  },
  async resolveById() {
    return null;
  },
  async revoke() {},
};

const bearerVerifier = async () => new Response(null, { status: 500 });

const exchangeScript = async (): Promise<string> => {
  const app = createEmbedApp({ sessions, bearerVerifier, publicOrigin: "http://localhost" });
  const response = await app.request("/api/viewer/exchange");
  assert.equal(response.status, 200);
  const html = await response.text();
  const script = html.split("<script>")[1]?.split("</script>")[0] ?? "";
  assert.ok(script.length > 0);
  return script;
};

const runExchangePage = async (
  script: string,
  options: {
    embedded: boolean;
    hash?: string;
    respond?: () => Promise<{ ok: boolean }>;
  },
) => {
  const historyCalls: Array<[null, string, string]> = [];
  const replaces: string[] = [];
  const attributes = new Map<string, string>();
  const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
  const location = {
    hash: options.hash ?? `#code=${CODE}&artifactId=${ARTIFACT_ID}`,
    pathname: "/api/viewer/exchange",
    search: "",
    replace: (url: string) => {
      replaces.push(url);
    },
  };
  const history = {
    replaceState: (state: null, title: string, url: string) => {
      historyCalls.push([state, title, url]);
    },
  };
  const document = {
    title: "",
    documentElement: {
      setAttribute: (name: string, value: string) => {
        attributes.set(name, value);
      },
    },
    body: { textContent: "" },
  };
  const window: Record<string, unknown> = {
    addEventListener: () => {},
    location,
    ...(options.embedded ? { opencode: {} } : {}),
  };
  const fetch = (url: string, init?: RequestInit) => {
    fetchCalls.push({ url, init });
    return options.respond ? options.respond() : new Promise<{ ok: boolean }>(() => {});
  };
  const timers: (() => void)[] = [];
  const setTimeout = (run: () => void) => {
    timers.push(run);
  };
  runInNewContext(script, { window, document, location, history, URL, URLSearchParams, fetch, setTimeout });
  for (let run = timers.shift(); run !== undefined; run = timers.shift()) run();
  await new Promise<void>((resolve) => setImmediate(resolve));
  return { fetchCalls, historyCalls, replaces, attributes, document };
};

const viewerWithTitle = (title: string) => {
  let asks = 0;
  let current = 1_000_000;
  const waits: Array<{ seconds: number; resolve: (value: number) => void }> = [];
  const created: string[] = [];
  const navigated: Array<{ id: string; url: string }> = [];
  const host: ViewerEmbedHost = {
    async create(url) {
      created.push(url);
      return "e1";
    },
    navigate(id, url) {
      navigated.push({ id, url });
    },
    reload() {},
    close() {},
    state() {
      return { status: "ready", loading: false, url: EXCHANGE_URL, title };
    },
    async eval() {
      throw new Error("eval unavailable");
    },
  };
  const embed = new ViewerEmbed({
    artifactId: ARTIFACT_ID,
    base: BASE,
    host,
    embedUrl: async () => {
      asks += 1;
      return { url: `${EXCHANGE_URL}#code=${asks}` };
    },
    openExternal: () => {},
    wait: (seconds) => new Promise<number>((resolve) => waits.push({ seconds, resolve })),
    now: () => current,
    changed: () => {},
  });
  return {
    embed,
    asks: () => asks,
    created,
    navigated,
    waits,
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
  };
};

test("a refused exchange title makes the panel retry once and then show login", async () => {
  const script = await exchangeScript();
  const page = await runExchangePage(script, { embedded: true, respond: async () => ({ ok: false }) });
  assert.equal(page.attributes.get("data-embed-state"), "login");
  assert.equal(page.document.title, "Artiflow viewer: login");
  const viewer = viewerWithTitle(page.document.title);
  const startedAt = viewer.now();
  await viewer.embed.open();
  assert.equal(viewer.asks(), 1);
  await viewer.embed.poll();
  assert.equal(viewer.asks(), 2);
  assert.equal(viewer.created.length, 1);
  assert.equal(viewer.navigated.length, 1);
  assert.equal(viewer.embed.snapshot().phase, "loading");
  await viewer.embed.poll();
  assert.equal(viewer.asks(), 2);
  assert.deepEqual(viewer.embed.snapshot(), { phase: "login", message: "", embed: "e1" });
  assert.equal(viewer.now(), startedAt);
  assert.notEqual(viewer.embed.snapshot().message, EMBED_TIMEOUT_ERROR);
  assert.ok(viewer.waits.length > 0);
});

test("a rejecting exchange request also produces the login title", async () => {
  const script = await exchangeScript();
  const page = await runExchangePage(script, {
    embedded: true,
    respond: async () => {
      throw new Error("network");
    },
  });
  assert.equal(page.attributes.get("data-embed-state"), "login");
  assert.equal(page.document.title, "Artiflow viewer: login");
  const viewer = viewerWithTitle(page.document.title);
  await viewer.embed.open();
  await viewer.embed.poll();
  await viewer.embed.poll();
  assert.deepEqual(viewer.embed.snapshot(), { phase: "login", message: "", embed: "e1" });
});

test("a fragment without a code shows the login title and never fetches", async () => {
  const script = await exchangeScript();
  const page = await runExchangePage(script, {
    embedded: true,
    hash: `#artifactId=${ARTIFACT_ID}`,
  });
  assert.equal(page.attributes.get("data-embed-state"), "login");
  assert.equal(page.document.title, "Artiflow viewer: login");
  assert.equal(page.fetchCalls.length, 0);
});

test("a page outside OpenCode shows the denied title and the panel shows denied", async () => {
  const script = await exchangeScript();
  const page = await runExchangePage(script, { embedded: false });
  assert.equal(page.attributes.get("data-embed-state"), "denied");
  assert.equal(page.document.title, "Artiflow viewer: denied");
  assert.equal(page.document.body.textContent, "This page only works inside OpenCode.");
  assert.equal(page.fetchCalls.length, 0);
  const viewer = viewerWithTitle(page.document.title);
  await viewer.embed.open();
  await viewer.embed.poll();
  assert.deepEqual(viewer.embed.snapshot(), { phase: "denied", message: "", embed: "e1" });
});

test("the pending title is not a state and the panel stays loading", async () => {
  const script = await exchangeScript();
  const page = await runExchangePage(script, { embedded: true });
  assert.equal(page.attributes.get("data-embed-state"), "pending");
  assert.equal(page.document.title, "Artiflow viewer");
  const viewer = viewerWithTitle(page.document.title);
  await viewer.embed.open();
  await viewer.embed.poll();
  assert.equal(viewer.embed.snapshot().phase, "loading");
  assert.equal(viewer.embed.snapshot().message, "");
});
