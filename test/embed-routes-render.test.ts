import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

type RouteRequest = { method(): string; url(): string };
type Route = {
  request(): RouteRequest;
  fulfill(options: { status: number; contentType?: string; body?: string }): Promise<void>;
};
type Page = {
  route(pattern: string, handler: (route: Route) => Promise<void>): Promise<void>;
  goto(url: string): Promise<unknown>;
  getByLabel(label: string): { count(): Promise<number> };
  evaluate<T>(fn: () => T): Promise<T>;
  url(): string;
  close(): Promise<void>;
};
type Browser = {
  newPage(options?: { viewport?: { width: number; height: number } }): Promise<Page>;
  close(): Promise<void>;
};

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
const EMBED_CACHE_DIR = fileURLToPath(new URL(`../node_modules/.vite-embed-${process.pid}`, import.meta.url));
const require = createRequire(new URL("../apps/dashboard/package.json", import.meta.url));
const { chromium } = require("@playwright/test") as {
  chromium: { launch(): Promise<Browser>; executablePath(): string };
};
const NO_BROWSER_REASON = existsSync(chromium.executablePath())
  ? false
  : "Playwright Chromium not installed; browser e2e covers this";

let server: Awaited<ReturnType<typeof createServer>> | null = null;
let browser: Browser | null = null;
let ORIGIN = "";

if (!NO_BROWSER_REASON) {
  const started = await createServer({
    configFile,
    cacheDir: EMBED_CACHE_DIR,
    server: { host: "127.0.0.1", port: 0, strictPort: false },
    logLevel: "silent",
  });
  try {
    await started.listen();
    const address = started.httpServer?.address();
    if (address === null || address === undefined || typeof address === "string") throw new Error("no dev port");
    ORIGIN = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch();
    server = started;
  } catch (error) {
    await started.close();
    rmSync(EMBED_CACHE_DIR, { recursive: true, force: true });
    throw error;
  }
}

after(async () => {
  try {
    if (browser !== null) await browser.close();
    if (server !== null) await server.close();
  } finally {
    rmSync(EMBED_CACHE_DIR, { recursive: true, force: true });
  }
});

const OWNER = { id: "owner-1", name: "E2E Owner", email: "e2e-owner@example.test", image: null };
const REVISION = "11111111-1111-4111-8111-111111111111";

type Fixture = { id: string; title: string; kind: "doc" | "canvas" | "deck" | "html"; path: string };

const FIXTURES: readonly Fixture[] = [
  {
    id: "10000000-0000-4000-8000-000000000001",
    title: "Embed canvas",
    kind: "canvas",
    path: "/canvas/10000000-0000-4000-8000-000000000001?embed=1",
  },
  {
    id: "10000000-0000-4000-8000-000000000002",
    title: "Embed deck",
    kind: "deck",
    path: "/deck/10000000-0000-4000-8000-000000000002?embed=1",
  },
  {
    id: "10000000-0000-4000-8000-000000000003",
    title: "Embed document",
    kind: "doc",
    path: "/edit/10000000-0000-4000-8000-000000000003?view=read&embed=1",
  },
  {
    id: "10000000-0000-4000-8000-000000000004",
    title: "Embed page",
    kind: "html",
    path: "/view/10000000-0000-4000-8000-000000000004?embed=1",
  },
];

const fixtureOf = (id: string): Fixture | undefined => FIXTURES.find((fixture) => fixture.id === id);

const scene = {
  formatVersion: 2,
  pages: [{ id: "page-1", name: "Page 1" }],
  frames: [
    {
      id: "frame-1",
      name: "Board",
      x: 0,
      y: 0,
      w: 1280,
      h: 800,
      page: "page-1",
      nodes: [{ id: "text-1", type: "text", text: "Embed body", x: 100, y: 100, w: 400, h: 100 }],
    },
  ],
  nodes: [],
};

const answer = async (route: Route, url: URL, fixture: Fixture | undefined): Promise<void> => {
  const json = (status: number, value: unknown) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(value) });
  const path = url.pathname;
  if (path === "/api/auth/get-session") return json(200, { user: OWNER });
  if (fixture === undefined) return json(404, { error: "not_found" });
  if (path === `/api/artifacts/${fixture.id}`) {
    return json(200, {
      id: fixture.id,
      title: fixture.title,
      kind: fixture.kind,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
      revision: {
        id: REVISION,
        revisionNumber: 2,
        sha256: "sha-2",
        sizeBytes: 100,
      },
      canEdit: true,
      capabilities: { share: true, delete: true },
      access: "owner",
    });
  }
  if (path === `/api/artifacts/${fixture.id}/published` && (fixture.kind === "canvas" || fixture.kind === "deck")) {
    return json(200, {
      kind: "canvas",
      artifactId: fixture.id,
      revisionId: REVISION,
      revisionNumber: 2,
      access: "edit",
      scene,
    });
  }
  if (path === `/api/artifacts/${fixture.id}/revisions`) {
    return json(200, { revisions: [{ id: REVISION, revisionNumber: 2, createdAt: "2026-01-02T10:00:00.000Z" }] });
  }
  if (path === `/api/artifacts/${fixture.id}/comments`) {
    return json(200, { canComment: true, comments: [] });
  }
  if (path === `/api/artifacts/${fixture.id}/document`) {
    if (fixture.kind === "doc") {
      return json(200, {
        artifactId: fixture.id,
        title: fixture.title,
        kind: "doc",
        revisionId: REVISION,
        revisionNumber: 2,
        formatVersion: 2,
        schemaVersion: 1,
        doc: {
          type: "doc",
          attrs: { schemaVersion: 1 },
          content: [
            {
              type: "paragraph",
              attrs: { nodeId: "n_00000000000000000000000000000001" },
              content: [{ type: "text", text: "Embed body" }],
            },
          ],
        },
        seq: 5,
        publishedSeq: 5,
      });
    }
    return json(200, {
      revisionId: REVISION,
      revisionNumber: 2,
      sha256: "sha-2",
      nonce: "embed-nonce",
      html: '<!doctype html><html><body><h1 id="embed-title">Embed page body</h1></body></html>',
      canComment: true,
    });
  }
  return json(404, { error: "not_found" });
};

const until = async <T>(read: () => Promise<T>, done: (value: T) => boolean, timeout = 30_000): Promise<T> => {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error("the screen did not settle before the timeout");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

const openEmbed = async (fixture: Fixture): Promise<void> => {
  if (browser === null) throw new Error("the embed browser is unavailable");
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.route("**/api/**", (route) =>
      answer(
        route,
        new URL(route.request().url()),
        fixtureOf(new URL(route.request().url()).pathname.split("/")[3] ?? ""),
      ),
    );
    await page.goto(`${ORIGIN}${fixture.path}`);
    const text = await until(
      () =>
        page.evaluate(
          () => (globalThis as unknown as { document: { body: { innerText: string } } }).document.body.innerText,
        ),
      (value) => value.includes(fixture.title) && value.includes("You can view"),
    );
    assert.ok(text.includes("artiflow"), `${fixture.kind} renders the wordmark`);
    assert.ok(text.includes(fixture.title), `${fixture.kind} renders the artifact title`);
    assert.ok(text.includes("v2"), `${fixture.kind} renders the revision version`);
    assert.equal(await page.getByLabel("Open in Artiflow").count(), 1, `${fixture.kind} links Open in Artiflow`);
    assert.equal(await page.getByLabel("Back to library").count(), 0, `${fixture.kind} hides Back to library`);
    assert.equal(await page.getByLabel("Share").count(), 0, `${fixture.kind} hides Share`);
    assert.equal(text.includes("Saved and published"), false, `${fixture.kind} hides the owner status`);
    assert.equal(text.includes("You can view"), true, `${fixture.kind} shows the viewer status`);
    const current = new URL(page.url());
    assert.equal(current.pathname, new URL(`${ORIGIN}${fixture.path}`).pathname);
    assert.ok(
      ["1", '"1"'].includes(current.searchParams.get("embed") ?? ""),
      `${fixture.kind} keeps embed after the route settles: ${current.search}`,
    );
  } finally {
    await page.close();
  }
};

test(
  "every surface renders the embed frame instead of owner chrome for a real ?embed=1 URL",
  { skip: NO_BROWSER_REASON },
  async () => {
    for (const fixture of FIXTURES) await openEmbed(fixture);
  },
);
