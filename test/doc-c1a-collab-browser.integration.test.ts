import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright-core";

import { docDigest, validateDocState, type DocBlockNode, type DocState } from "@artiflow/domain/doc";
import { buildAnchorMap } from "@artiflow/domain/doc-operations";

import { createApiApp } from "../apps/api/src/app.ts";
import { createAuthHolder } from "../apps/api/src/auth-holder.ts";
import { loadConfig, type AppConfig } from "../apps/api/src/config.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { postgresDocStore } from "../apps/api/src/adapters/postgres/doc-store.ts";
import { createRooms, type Rooms } from "../apps/api/src/collab/rooms.ts";
import { attachCollabServer, createSessionAuthorizer, type CollabServer } from "../apps/api/src/collab/socket.ts";
import { wrapDocPersistenceMetadata } from "../apps/api/src/domain/documents/doc-tool-transport.ts";
import { publicResource } from "../apps/api/src/oauth.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { seedTrustedAccount, signInTrustedAccount } from "./helpers/trusted-accounts.ts";
import { createPkce } from "./helpers/oauth.ts";

type BrowserRect = { top: number; bottom: number; left: number; right: number; width: number; height: number };
type BrowserElement = {
  textContent: string | null;
  tagName: string;
  innerText: string | null;
  getAttribute: (name: string) => string | null;
  hasAttribute: (name: string) => boolean;
  contains: (node: BrowserElement | null) => boolean;
  click: () => void;
  getBoundingClientRect: () => BrowserRect;
  childNodes: ArrayLike<BrowserElement>;
  nodeType: number;
  querySelectorAll: (selector: string) => ArrayLike<BrowserElement>;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  parentElement: BrowserElement | null;
  firstChild: BrowserElement | null;
  className?: unknown;
  closest: (selector: string) => BrowserElement | null;
};
type BrowserDocument = {
  querySelector: (selector: string) => BrowserElement | null;
  querySelectorAll: (selector: string) => ArrayLike<BrowserElement>;
  elementFromPoint: (x: number, y: number) => BrowserElement | null;
  body: BrowserElement;
  activeElement: BrowserElement | null;
  documentElement: { scrollWidth: number; clientWidth: number };
  visibilityState: string;
  hidden: boolean;
  addEventListener: (type: string, listener: (event: BrowserPointerEvent) => void) => void;
  createRange: () => {
    selectNodeContents: (node: BrowserElement) => void;
    collapse: (toStart: boolean) => void;
    setStart: (node: BrowserElement, offset: number) => void;
    setEnd: (node: BrowserElement, offset: number) => void;
    toString: () => string;
  };
  dispatchEvent: (event: unknown) => void;
};
type BrowserPointerEvent = { pointerType?: string };
declare const document: BrowserDocument;
declare const window: {
  innerWidth: number;
  innerHeight: number;
  getSelection: () => {
    anchorNode: BrowserElement | null;
    anchorOffset: number;
    focusOffset: number;
    isCollapsed: boolean;
    toString: () => string;
    removeAllRanges: () => void;
    addRange: (range: unknown) => void;
  } | null;
  getComputedStyle: (element: BrowserElement) => {
    display: string;
    position: string;
    visibility: string;
    opacity: string;
    pointerEvents: string;
  };
  matchMedia: (query: string) => { matches: boolean };
  dispatchEvent: (event: unknown) => void;
  requestAnimationFrame: (callback: () => void) => number;
};
declare const navigator: { maxTouchPoints: number };
declare const Event: new (type: string) => unknown;
declare const Element: { new (): BrowserElement };
declare const MutationObserver: new (callback: () => void) => {
  observe: (target: BrowserElement, options: Record<string, unknown>) => void;
};

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const READY = Boolean(DATABASE_URL && process.env.ARTIFLOW_AUTH_SECRET);
const SKIP = READY ? false : "DATABASE_URL or ARTIFLOW_AUTH_SECRET missing; run with --env-file=.env.local";
const NO_BROWSER = existsSync(chromium.executablePath())
  ? false
  : "Playwright Chromium not installed; browser e2e covers this";
const SKIP_BROWSER = SKIP || NO_BROWSER;

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const rawState = (content: unknown[]): Record<string, unknown> => ({
  formatVersion: 2,
  kind: "doc",
  doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
});

const okState = (input: unknown): DocState => {
  const validated = validateDocState(input);
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} at ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("invalid fixture");
  return validated.value;
};

const paragraph = (nodeId: string, text: string) => ({
  type: "paragraph",
  attrs: { nodeId },
  content: text === "" ? [] : [{ type: "text", text }],
});

const heading = (nodeId: string, text: string, level = 1, options: { titleLink?: boolean } = {}) => ({
  type: "heading",
  attrs: { nodeId, level, ...(options.titleLink === true ? { titleLink: true } : {}) },
  content: [{ type: "text", text }],
});

const paragraphTexts = (state: DocState): string[] =>
  state.doc.content
    .filter((node): node is Extract<DocBlockNode, { type: "paragraph" }> => node.type === "paragraph")
    .map((node) =>
      node.content
        .map((child) => (child.type === "text" ? child.text : child.type === "hardBreak" ? "\n" : ""))
        .join(""),
    );

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = address !== null && typeof address === "object" ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });

const waitForHttp = async (url: string, timeoutMs = 30_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await fetch(url, { signal: AbortSignal.timeout(2000) }).then(
      (response) => response.ok,
      () => false,
    );
    if (ready) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`timed out waiting for ${url}`);
};

const seedArtifact = async (
  pool: Pool,
  input: { ownerId: string; editorId?: string; readerId?: string; state: DocState; title: string },
): Promise<string> => {
  const artifactId = randomUUID();
  const revisionId = randomUUID();
  await pool.query(`insert into artifacts ("id", "ownerId", "title", "kind") values ($1, $2, $3, 'doc')`, [
    artifactId,
    input.ownerId,
    input.title,
  ]);
  await pool.query(
    `insert into "artifactRevisions" ("id", "artifactId", "tabId", "revision", "formatVersion", "seqFrom", "seqTo", "sizeBytes", "sha256", "storageKey")
     values ($1, $2, 'main', 1, 2, 0, 0, $3, $4, $5)`,
    [revisionId, artifactId, JSON.stringify(input.state).length, "a".repeat(64), `artifacts/seed-${artifactId}`],
  );
  await pool.query(`update artifacts set "currentRevisionId" = $1, "observedSizeBytes" = $2 where id = $3`, [
    revisionId,
    JSON.stringify(input.state).length,
    artifactId,
  ]);
  await pool.query(
    `insert into "documentTabs" ("artifactId", "tabId", "name", "position", "currentRevisionId") values ($1, 'main', 'main', 0, $2)`,
    [artifactId, revisionId],
  );
  await pool.query(
    `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state", "anchors", "anchorMap", "protectedNodes")
     values ($1, 'main', 0, 2, $2::jsonb, '[]'::jsonb, $3::jsonb, '[]'::jsonb)`,
    [artifactId, JSON.stringify(input.state), JSON.stringify(buildAnchorMap([]))],
  );
  if (input.editorId !== undefined) {
    await pool.query(
      `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'editor')`,
      [artifactId, input.editorId, input.ownerId],
    );
  }
  if (input.readerId !== undefined) {
    await pool.query(
      `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'reader')`,
      [artifactId, input.readerId, input.ownerId],
    );
  }
  return artifactId;
};

const draftState = async (database: Database, artifactId: string): Promise<{ seq: number; state: DocState }> => {
  const rows = await database.pool.query<{ seq: number; state: unknown }>(
    `select seq, state from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
    [artifactId],
  );
  const row = rows.rows[0];
  assert.ok(row);
  const validated = validateDocState(row.state);
  assert.equal(validated.ok, true);
  if (!validated.ok) throw new Error("invalid draft");
  return { seq: row.seq, state: validated.value };
};

const earnToken = async (input: {
  baseUrl: string;
  origin: string;
  cookie: string;
  scope: string;
  resource: string;
}): Promise<string> => {
  const redirectUri = `${input.origin}/oauth/callback`;
  const request = (path: string, init: RequestInit = {}) =>
    fetch(`${input.baseUrl}${path}`, { ...init, signal: AbortSignal.timeout(30_000) });
  const registration = await request("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "C1a browser e2e",
      redirect_uris: [redirectUri],
      application_type: "native",
      token_endpoint_auth_method: "none",
      resources: [input.resource],
    }),
  });
  if (registration.status !== 201)
    throw new Error(`registration failed: HTTP ${registration.status} ${await registration.text()}`);
  const { client_id: clientId } = (await registration.json()) as { client_id: string };
  const pkce = createPkce();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: input.scope,
    resource: input.resource,
    state: randomUUID(),
    code_challenge: pkce.challenge,
    code_challenge_method: "S256",
  });
  const authorized = await request(`/api/auth/oauth2/authorize?${params}`, {
    headers: { "sec-fetch-mode": "cors", cookie: input.cookie },
    redirect: "manual",
  });
  if (authorized.status !== 200) throw new Error(`authorize failed: HTTP ${authorized.status}`);
  const { url } = (await authorized.json()) as { url: string };
  assert.ok(url.startsWith("/consent?"));
  const consent = await request("/api/auth/oauth2/consent", {
    method: "POST",
    headers: { "content-type": "application/json", origin: input.origin, cookie: input.cookie },
    body: JSON.stringify({ accept: true, oauth_query: url.slice("/consent?".length) }),
  });
  if (consent.status !== 200) throw new Error(`consent failed: HTTP ${consent.status}`);
  const callback = (await consent.json()) as { url: string };
  const code = new URL(callback.url).searchParams.get("code") ?? "";
  assert.ok(code.length > 0);
  const exchanged = await request("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      redirect_uri: redirectUri,
      code,
      code_verifier: pkce.verifier,
      resource: input.resource,
    }).toString(),
  });
  if (exchanged.status !== 200) throw new Error(`exchange failed: HTTP ${exchanged.status} ${await exchanged.text()}`);
  return ((await exchanged.json()) as { access_token: string }).access_token;
};

const callMcp = async (
  baseUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> => {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    result?: { isError?: boolean; content?: { type?: string; text?: string }[] };
    error?: { message?: string };
  };
  assert.ok(body.result, `MCP call failed: ${body.error?.message ?? "no result"}`);
  return JSON.parse(body.result.content?.[0]?.text ?? "{}") as Record<string, unknown>;
};

const openEditor = async (input: {
  browser: Browser;
  origin: string;
  artifactId: string;
  cookie: string;
  viewport?: { width: number; height: number };
  touch?: boolean;
  readOnly?: boolean;
  blockGenerationStream?: boolean;
}): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await input.browser.newContext({
    viewport: input.viewport ?? { width: 1440, height: 900 },
    ...(input.touch === true ? { hasTouch: true, isMobile: true } : {}),
  });
  const separator = input.cookie.indexOf("=");
  await context.addCookies([
    {
      name: input.cookie.slice(0, separator),
      value: input.cookie.slice(separator + 1),
      domain: "127.0.0.1",
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  if (input.blockGenerationStream === true) {
    await context.addInitScript(() => {
      class SilentEventSource {
        onmessage: ((event: MessageEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;
        close(): void {}
      }
      Object.defineProperty(globalThis, "EventSource", { value: SilentEventSource, configurable: true });
    });
  }
  const page = await context.newPage();
  page.on("console", (message) => console.log("[browser console]", message.type(), message.text().slice(0, 400)));
  page.on("pageerror", (error) => console.log("[browser pageerror]", error.message));
  page.on("requestfailed", (request) => console.log("[browser failed]", request.url(), request.failure()?.errorText));
  page.on("response", (response) => {
    if (response.status() >= 400)
      void response
        .text()
        .then((text) => console.log("[browser response]", response.status(), response.url(), text.slice(0, 300)))
        .catch(() => undefined);
  });
  await page.goto(`${input.origin}/edit/${input.artifactId}`, { waitUntil: "domcontentloaded" });
  try {
    await page.waitForSelector(".doc-editor-content", { timeout: 8_000 });
  } catch (error) {
    console.log(
      "[openEditor debug]",
      page.url(),
      (
        await page
          .locator("body")
          .innerText()
          .catch(() => "")
      ).slice(0, 600),
    );
    throw error;
  }
  await page.waitForFunction(
    (readOnly) =>
      document.querySelector('[data-testid="doc-connection"]')?.textContent ===
        (readOnly ? "Read-only" : "Connected") &&
      document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
    input.readOnly === true,
    { timeout: 20_000 },
  );
  return { context, page };
};

const waitSaved = async (page: Page, timeout = 15_000): Promise<void> => {
  await page.waitForFunction(() => document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved", null, {
    timeout,
  });
};

const waitParagraphs = async (page: Page, expected: readonly string[], timeout = 15_000): Promise<void> => {
  try {
    await page.waitForFunction(
      (texts) => {
        const actual = Array.from(document.querySelectorAll(".doc-editor-content > p")).map(
          (node) => node.textContent ?? "",
        );
        return texts.every((text) => actual.includes(text));
      },
      [...expected],
      { timeout },
    );
  } catch (error) {
    const actual = await page.evaluate(() => ({
      texts: Array.from(document.querySelectorAll(".doc-editor-content > p")).map((node) => node.textContent ?? ""),
      conflict: document.querySelector(".doc-conflict-bar")?.textContent ?? null,
      save: document.querySelector('[data-testid="doc-save"]')?.textContent,
      connection: document.querySelector('[data-testid="doc-connection"]')?.textContent,
    }));
    throw new Error(
      `paragraphs did not converge: expected ${JSON.stringify(expected)} actual ${JSON.stringify(actual)} (${error instanceof Error ? error.message : "timeout"})`,
    );
  }
};

const waitBlockOrder = async (page: Page, ids: readonly string[], timeout = 15_000): Promise<void> => {
  try {
    await page.waitForFunction(
      (expected) => {
        const actual = Array.from(document.querySelectorAll(".doc-editor-content > *")).map((node) =>
          node.getAttribute("data-node-id"),
        );
        return JSON.stringify(actual) === JSON.stringify(expected);
      },
      [...ids],
      { timeout },
    );
  } catch (error) {
    const actual = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".doc-editor-content > *")).map((node) => ({
        id: node.getAttribute("data-node-id"),
        text: node.textContent ?? "",
      })),
    );
    throw new Error(
      `block order did not converge: expected ${JSON.stringify(ids)} actual ${JSON.stringify(actual)} (${error instanceof Error ? error.message : "timeout"})`,
    );
  }
};

const waitHeadingText = async (page: Page, nodeId: string, expected: string, timeout = 15_000): Promise<void> => {
  await page.waitForFunction(
    ({ id, text }) => document.querySelector(`.doc-editor-content h1[data-node-id="${id}"]`)?.textContent === text,
    { id: nodeId, text: expected },
    { timeout },
  );
};

const waitStoredTitleValue = async (read: () => Promise<string>, expected: string, timeout = 8_000): Promise<void> => {
  const deadline = Date.now() + timeout;
  let current = await read();
  while (current !== expected && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    current = await read();
  }
  assert.equal(current, expected, `stored artifact title becomes "${expected}"`);
};

const readHeaderTitle = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const input = document.querySelector('input[aria-label="Document title"]') as unknown as {
      value?: string;
    } | null;
    if (input !== null) return input.value ?? "";
    return (document.querySelector("#doc-title")?.textContent ?? "").trim();
  });

const waitHeaderTitle = async (page: Page, expected: string, timeout = 15_000): Promise<void> => {
  await page.waitForFunction(
    (text) => {
      const input = document.querySelector('input[aria-label="Document title"]') as unknown as {
        value?: string;
      } | null;
      if (input !== null) return (input.value ?? "") === text;
      return (document.querySelector("#doc-title")?.textContent ?? "").trim() === text;
    },
    expected,
    { timeout },
  );
};

const waitForBoldText = async (page: Page, nodeId: string, expected: string, timeout = 15_000): Promise<void> => {
  await page.waitForFunction(
    ({ id, text }) =>
      Array.from(document.querySelectorAll(`.doc-editor-content [data-node-id="${id}"] strong`)).some(
        (node) => node.textContent === text,
      ),
    { id: nodeId, text: expected },
    { timeout },
  );
};

const moveBlockUp = async (page: Page, nodeId: string): Promise<void> => {
  await page.locator(`.doc-editor-content [data-node-id="${nodeId}"]`).click();
  await page.waitForSelector(".doc-gutter-handle", { state: "visible", timeout: 8_000 });
  await page.locator(".doc-gutter-handle").click();
  await page.getByRole("menuitem", { name: "Move block up" }).click();
};

const placeCaretAtEnd = async (page: Page, nodeId: string): Promise<void> => {
  const selector = `.doc-editor-content [data-node-id="${nodeId}"]`;
  await page.locator(selector).first().click();
  await page.keyboard.press("End");
};

const typeBurst = async (page: Page, text: string, minDelayMs: number, maxDelayMs: number): Promise<void> => {
  for (const character of text) {
    await page.keyboard.type(character);
    const delay = minDelayMs + Math.floor(Math.random() * (maxDelayMs - minDelayMs + 1));
    await page.waitForTimeout(delay);
  }
};

const watchConflicts = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const host = globalThis as unknown as {
      __c1aConflictSeen?: number;
      MutationObserver: typeof MutationObserver;
      document: BrowserDocument;
    };
    host.__c1aConflictSeen = 0;
    const mark = (): void => {
      if (host.document.querySelector(".doc-conflict-bar") !== null) host.__c1aConflictSeen = 1;
    };
    mark();
    new host.MutationObserver(mark).observe(host.document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
};

const conflictSeen = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const host = globalThis as unknown as { __c1aConflictSeen?: number };
    return host.__c1aConflictSeen ?? 0;
  });

const readOutboxLengths = (page: Page): Promise<number[]> =>
  page.evaluate(() => {
    const storage = (globalThis as unknown as { localStorage: Storage }).localStorage;
    const lengths: number[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key === null || !key.includes("doc:outbox")) continue;
      const raw = storage.getItem(key);
      if (raw === null || raw === "") continue;
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) lengths.push(parsed.length);
      } catch {
        lengths.push(-1);
      }
    }
    return lengths;
  });

type Harness = {
  apiUrl: string;
  uiUrl: string;
  database: Database;
  stop: () => Promise<void>;
};

const startHarness = async (): Promise<Harness> => {
  const apiPort = await freePort();
  const uiPort = await freePort();
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const uiUrl = `http://127.0.0.1:${uiPort}`;
  const baseConfig = loadConfig(process.env);
  const config: AppConfig = {
    ...baseConfig,
    apiHost: "127.0.0.1",
    apiPort,
    publicOrigin: uiUrl,
    internalOrigin: apiUrl,
  };
  const workspace = memoryStore();
  const databaseRef: { current: Database | null } = { current: null };
  let server: ReturnType<typeof serve> | null = null;
  let collab: CollabServer | null = null;
  let rooms: Rooms | null = null;
  let vite: ChildProcess | null = null;
  let admin: Pool | null = null;
  let databaseName = "";
  const rawUrl = new URL(DATABASE_URL);
  admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `artiflow_c1a_browser_${randomUUID().replaceAll("-", "")}`;
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  const databaseUrl = new URL(rawUrl.toString());
  databaseUrl.pathname = `/${databaseName}`;
  const database = createDatabase(databaseUrl.toString());
  databaseRef.current = database;
  try {
    await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS });
    const documents = drizzleDocumentStore(database);
    rooms = createRooms({
      store: documents,
      artifactStore: workspace.store,
      docPersistence: wrapDocPersistenceMetadata(postgresDocStore(database)),
      debounceMs: 20,
      log: () => undefined,
    });
    const holder = createAuthHolder({ config, database });
    const app = createApiApp({ config, database, store: workspace.store, auth: holder, docRooms: rooms });
    server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
      const started = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: apiPort }, () => resolve(started));
      started.once("error", reject);
    });
    collab = attachCollabServer({
      server,
      rooms,
      authorize: createSessionAuthorizer({ database, auth: holder.auth }),
      allowedOrigin: config.publicOrigin,
      reauthorizeMs: 60_000,
    });
    const viteBin = `${ROOT}node_modules/vite/bin/vite.js`;
    vite = spawn(
      "node",
      [
        viteBin,
        "--config",
        "apps/dashboard/vite.config.ts",
        "--port",
        String(uiPort),
        "--strictPort",
        "--host",
        "127.0.0.1",
      ],
      {
        cwd: ROOT,
        env: { ...process.env, ARTIFLOW_API_PROXY_TARGET: apiUrl },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    await waitForHttp(`${uiUrl}/`);
    return {
      apiUrl,
      uiUrl,
      database,
      stop: async () => {
        await new Promise<void>((resolve) => {
          if (vite === null || vite.exitCode !== null) return resolve();
          vite.once("exit", () => resolve());
          vite.kill("SIGTERM");
          setTimeout(() => {
            vite?.kill("SIGKILL");
            resolve();
          }, 3000);
        });
        await collab?.close().catch(() => undefined);
        await rooms?.closeAll().catch(() => undefined);
        await new Promise<void>((resolve) => {
          if (server === null) return resolve();
          server.close(() => resolve());
        });
        await database.close().catch(() => undefined);
        await admin?.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName)).catch(() => undefined);
        await admin?.end().catch(() => undefined);
      },
    };
  } catch (error) {
    await collab?.close().catch(() => undefined);
    await rooms?.closeAll().catch(() => undefined);
    vite?.kill("SIGKILL");
    await database.close().catch(() => undefined);
    await admin?.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName)).catch(() => undefined);
    await admin?.end().catch(() => undefined);
    throw error;
  }
};

test(
  "C1a preserves simultaneous edits in different paragraphs across 13 rounds, resolves same-block boundaries and survives reconnect and MCP replay",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "C1a Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "C1a Editor" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const editorCookie = await signInTrustedAccount(apiUrl, uiUrl, editorAccount);

      const state = okState(
        rawState([
          heading(nodeIdOf(1), "C1a colaboración"),
          paragraph(nodeIdOf(2), "A: "),
          paragraph(nodeIdOf(3), "B: "),
        ]),
      );
      const artifactId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state,
        title: "C1a concurrent typing",
      });

      const a = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      const b = await openEditor({ browser, origin: uiUrl, artifactId, cookie: editorCookie });
      await watchConflicts(a.page);
      await watchConflicts(b.page);
      await placeCaretAtEnd(a.page, nodeIdOf(2));
      await placeCaretAtEnd(b.page, nodeIdOf(3));

      const expectedA: string[] = [];
      const expectedB: string[] = [];
      for (let round = 1; round <= 13; round += 1) {
        const tokenA = `a${round.toString().padStart(2, "0")}; `;
        const tokenB = `b${round.toString().padStart(2, "0")}; `;
        expectedA.push(tokenA);
        expectedB.push(tokenB);
        await Promise.all([typeBurst(a.page, tokenA, 60, 180), typeBurst(b.page, tokenB, 60, 180)]);
        await waitParagraphs(a.page, [`A: ${expectedA.join("")}`, `B: ${expectedB.join("")}`], 20_000);
        await waitParagraphs(b.page, [`A: ${expectedA.join("")}`, `B: ${expectedB.join("")}`], 20_000);
        await waitSaved(a.page, 20_000);
        await waitSaved(b.page, 20_000);
        assert.equal(await conflictSeen(a.page), 0, `session A had no spurious conflict on round ${round}`);
        assert.equal(await conflictSeen(b.page), 0, `session B had no spurious conflict on round ${round}`);
      }
      const finalA = `A: ${expectedA.join("")}`;
      const finalB = `B: ${expectedB.join("")}`;
      assert.deepEqual(await readOutboxLengths(a.page), []);
      assert.deepEqual(await readOutboxLengths(b.page), []);

      await a.page.reload({ waitUntil: "domcontentloaded" });
      await b.page.reload({ waitUntil: "domcontentloaded" });
      await a.page.waitForSelector(".doc-editor-content");
      await b.page.waitForSelector(".doc-editor-content");
      await waitParagraphs(a.page, [finalA, finalB], 20_000);
      await waitParagraphs(b.page, [finalA, finalB], 20_000);
      const stored = await draftState(database, artifactId);
      assert.deepEqual(paragraphTexts(stored.state), [finalA, finalB]);
      assert.equal(docDigest(stored.state), docDigest(stored.state));

      const mcpToken = await earnToken({
        baseUrl: apiUrl,
        origin: uiUrl,
        cookie: ownerCookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: uiUrl }),
      });
      const seqBefore = stored.seq;
      const mcpNodeId = nodeIdOf(0xabc);
      const mcpArgs = {
        artifactId,
        baseSeq: seqBefore,
        idempotencyKey: `c1a-mcp-${artifactId}`,
        ops: [
          {
            op: "insert_nodes",
            parent: "doc",
            index: 3,
            nodes: [paragraph(mcpNodeId, "MCP concurrent proof")],
          },
        ],
      };
      const mcpFirst = await callMcp(apiUrl, mcpToken, "document_apply", mcpArgs);
      assert.equal(mcpFirst.replayed, false);
      await waitParagraphs(a.page, [finalA, finalB, "MCP concurrent proof"], 20_000);
      await waitParagraphs(b.page, [finalA, finalB, "MCP concurrent proof"], 20_000);
      const mcpReplay = await callMcp(apiUrl, mcpToken, "document_apply", mcpArgs);
      assert.equal(mcpReplay.replayed, true);
      const afterMcp = await draftState(database, artifactId);
      assert.equal(afterMcp.seq, seqBefore + 1);
      assert.deepEqual(paragraphTexts(afterMcp.state), [finalA, finalB, "MCP concurrent proof"]);

      const sameBlockState = okState(
        rawState([
          heading(nodeIdOf(11), "Conflicto"),
          paragraph(nodeIdOf(12), "Shared: "),
          paragraph(nodeIdOf(13), "Tail: "),
        ]),
      );
      const sameBlockId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state: sameBlockState,
        title: "C1a same block",
      });
      const sa = await openEditor({ browser, origin: uiUrl, artifactId: sameBlockId, cookie: ownerCookie });
      const sb = await openEditor({ browser, origin: uiUrl, artifactId: sameBlockId, cookie: editorCookie });
      await placeCaretAtEnd(sa.page, nodeIdOf(12));
      await placeCaretAtEnd(sb.page, nodeIdOf(12));
      await Promise.all([typeBurst(sa.page, "REMOTE", 60, 120), typeBurst(sb.page, "LOCAL", 60, 120)]);
      const conflictDeadline = Date.now() + 20_000;
      let conflictPage: Page | null = null;
      while (Date.now() < conflictDeadline && conflictPage === null) {
        if ((await sa.page.locator(".doc-conflict-bar").count()) > 0) conflictPage = sa.page;
        else if ((await sb.page.locator(".doc-conflict-bar").count()) > 0) conflictPage = sb.page;
        else await sa.page.waitForTimeout(100);
      }
      assert.ok(conflictPage !== null, "the losing concurrent writer surfaced a conflict");
      const otherPage = conflictPage === sa.page ? sb.page : sa.page;
      const conflictText = await conflictPage.locator(".doc-conflict-bar").innerText();
      assert.match(conflictText, /REMOTE|LOCAL/, "the conflict names the competing drafts");
      const incomingText = await conflictPage.locator('[data-testid="doc-conflict-remote"]').innerText();
      const localText = await conflictPage.locator('[data-testid="doc-conflict-local"]').innerText();
      assert.match(incomingText, /REMOTE|LOCAL/);
      assert.match(localText, /REMOTE|LOCAL/);
      assert.notEqual(incomingText, localText, "both competing texts stay visible");
      assert.match(`${incomingText} ${localText}`, /REMOTE/);
      assert.match(`${incomingText} ${localText}`, /LOCAL/);
      const tailEditor = conflictPage.locator(`.doc-editor-content [data-node-id="${nodeIdOf(13)}"]`);
      await tailEditor.click();
      await conflictPage.keyboard.press("End");
      await conflictPage.keyboard.type(" still writable");
      await waitParagraphs(otherPage, ["Tail:  still writable"], 20_000);
      assert.match(await conflictPage.locator(".doc-conflict-bar").innerText(), /REMOTE|LOCAL/);
      await conflictPage.getByRole("button", { name: "Keep both" }).click();
      await waitSaved(conflictPage, 20_000);
      await waitSaved(otherPage, 20_000);
      await waitParagraphs(conflictPage, ["Shared: LOCAL", "Shared: REMOTE", "Tail:  still writable"], 20_000);
      await waitParagraphs(otherPage, ["Shared: LOCAL", "Shared: REMOTE", "Tail:  still writable"], 20_000);
      const sameAfter = await draftState(database, sameBlockId);
      const sameTexts = paragraphTexts(sameAfter.state);
      assert.equal(sameTexts.includes("Shared: LOCAL"), true);
      assert.equal(sameTexts.includes("Shared: REMOTE"), true);
      assert.equal(sameTexts.includes("Tail:  still writable"), true);
      const remoteIndex = sameTexts.indexOf("Shared: REMOTE");
      const localIndex = sameTexts.indexOf("Shared: LOCAL");
      const tailIndex = sameTexts.indexOf("Tail:  still writable");
      assert.equal(Math.abs(remoteIndex - localIndex), 1, "kept versions are adjacent");
      assert.equal(Math.min(remoteIndex, localIndex) < tailIndex, true, "kept versions stay at the conflict location");
      assert.equal(localIndex < tailIndex, true, "kept versions stay before later blocks");
      await sa.context.close();
      await sb.context.close();

      const orderState = okState(
        rawState([
          heading(nodeIdOf(51), "Orden"),
          paragraph(nodeIdOf(52), "Uno"),
          paragraph(nodeIdOf(53), "Dos"),
          paragraph(nodeIdOf(54), "Tres"),
          paragraph(nodeIdOf(55), "Cuatro"),
        ]),
      );
      const orderId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state: orderState,
        title: "C1a block order",
      });
      const oa = await openEditor({ browser, origin: uiUrl, artifactId: orderId, cookie: ownerCookie });
      const ob = await openEditor({ browser, origin: uiUrl, artifactId: orderId, cookie: editorCookie });
      const initialOrder = [nodeIdOf(51), nodeIdOf(52), nodeIdOf(53), nodeIdOf(54), nodeIdOf(55)];
      const movedOrder = [nodeIdOf(51), nodeIdOf(52), nodeIdOf(54), nodeIdOf(53), nodeIdOf(55)];
      await moveBlockUp(oa.page, nodeIdOf(54));
      await waitBlockOrder(oa.page, movedOrder);
      await waitBlockOrder(ob.page, movedOrder);
      await waitSaved(oa.page, 20_000);
      await waitSaved(ob.page, 20_000);
      const orderStored = await draftState(database, orderId);
      assert.deepEqual(
        orderStored.state.doc.content.map((node) => node.attrs.nodeId),
        movedOrder,
      );
      await placeCaretAtEnd(ob.page, nodeIdOf(55));
      await ob.page.keyboard.type("!");
      await waitParagraphs(oa.page, ["Cuatro!"], 20_000);
      await waitBlockOrder(oa.page, movedOrder);
      await waitBlockOrder(ob.page, movedOrder);
      await waitSaved(oa.page, 20_000);
      await waitSaved(ob.page, 20_000);
      const orderAfterTyping = await draftState(database, orderId);
      assert.deepEqual(
        orderAfterTyping.state.doc.content.map((node) => node.attrs.nodeId),
        movedOrder,
      );
      await oa.page.getByRole("button", { name: "Undo", exact: true }).click();
      await waitBlockOrder(oa.page, initialOrder);
      await waitBlockOrder(ob.page, initialOrder);
      await waitParagraphs(oa.page, ["Cuatro!"], 20_000);
      await waitSaved(oa.page, 20_000);
      await waitSaved(ob.page, 20_000);
      const orderAfterUndo = await draftState(database, orderId);
      assert.deepEqual(
        orderAfterUndo.state.doc.content.map((node) => node.attrs.nodeId),
        initialOrder,
      );
      await oa.page.reload({ waitUntil: "domcontentloaded" });
      await ob.page.reload({ waitUntil: "domcontentloaded" });
      await oa.page.waitForSelector(".doc-editor-content");
      await ob.page.waitForSelector(".doc-editor-content");
      await waitBlockOrder(oa.page, initialOrder);
      await waitBlockOrder(ob.page, initialOrder);
      await waitParagraphs(oa.page, ["Cuatro!"], 20_000);
      const remoteMovedOrder = [nodeIdOf(51), nodeIdOf(52), nodeIdOf(53), nodeIdOf(55), nodeIdOf(54)];
      await moveBlockUp(ob.page, nodeIdOf(55));
      await waitBlockOrder(ob.page, remoteMovedOrder);
      await waitBlockOrder(oa.page, remoteMovedOrder);
      await placeCaretAtEnd(oa.page, nodeIdOf(52));
      await oa.page.keyboard.type("?");
      await waitParagraphs(ob.page, ["Uno?"], 20_000);
      await waitBlockOrder(oa.page, remoteMovedOrder);
      await waitBlockOrder(ob.page, remoteMovedOrder);
      await waitSaved(oa.page, 20_000);
      await waitSaved(ob.page, 20_000);
      const orderStoredFinal = await draftState(database, orderId);
      assert.deepEqual(
        orderStoredFinal.state.doc.content.map((node) => node.attrs.nodeId),
        remoteMovedOrder,
      );
      await oa.page.reload({ waitUntil: "domcontentloaded" });
      await oa.page.waitForSelector(".doc-editor-content");
      await waitBlockOrder(oa.page, remoteMovedOrder);
      await waitParagraphs(oa.page, ["Uno?", "Cuatro!"], 20_000);
      await oa.context.close();
      await ob.context.close();

      const offlineState = okState(
        rawState([
          heading(nodeIdOf(21), "Reconexión"),
          paragraph(nodeIdOf(22), "Offline: "),
          paragraph(nodeIdOf(23), "Online: "),
        ]),
      );
      const offlineId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state: offlineState,
        title: "C1a reconnect",
      });
      let offline = false;
      const offlineRetries: number[] = [];
      const pairs = new Set<{ ws: { close: () => void }; server: { close: () => void } }>();
      const offlineContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const sepB = editorCookie.indexOf("=");
      await offlineContext.addCookies([
        {
          name: editorCookie.slice(0, sepB),
          value: editorCookie.slice(sepB + 1),
          domain: "127.0.0.1",
          path: "/",
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      await offlineContext.routeWebSocket(/\/api\/collab\//, (ws) => {
        if (offline) {
          offlineRetries.push(Date.now());
          ws.close();
          return;
        }
        const route = ws as unknown as {
          connectToServer: () => unknown;
          onClose: (handler: () => void) => void;
        };
        const server = route.connectToServer() as { close: () => void; onClose: (handler: () => void) => void };
        const pair = { ws: ws as unknown as { close: () => void }, server };
        pairs.add(pair);
        ws.onClose(() => server.close());
        server.onClose(() => ws.close());
      });
      const offlinePage = await offlineContext.newPage();
      await offlinePage.goto(`${uiUrl}/edit/${offlineId}`, { waitUntil: "domcontentloaded" });
      await offlinePage.waitForSelector(".doc-editor-content");
      await offlinePage.waitForFunction(
        () => document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
        null,
        { timeout: 20_000 },
      );
      const onlinePage = await openEditor({ browser, origin: uiUrl, artifactId: offlineId, cookie: ownerCookie });
      await placeCaretAtEnd(offlinePage, nodeIdOf(22));
      await placeCaretAtEnd(onlinePage.page, nodeIdOf(23));
      await offlinePage.evaluate(() => {
        const host = globalThis as unknown as {
          __c1aOfflineLog?: { connection: string[]; live: string[] };
          MutationObserver: typeof MutationObserver;
          document: BrowserDocument;
        };
        host.__c1aOfflineLog = { connection: [], live: [] };
        const connectionNode = host.document.querySelector('[data-testid="doc-connection"]');
        if (connectionNode !== null) {
          new host.MutationObserver(() => {
            const value = connectionNode.textContent ?? "";
            const log = host.__c1aOfflineLog?.connection ?? [];
            if (log[log.length - 1] !== value) {
              log.push(value);
              host.__c1aOfflineLog!.connection = log;
            }
          }).observe(connectionNode, { childList: true, characterData: true, subtree: true });
        }
        for (const live of Array.from(host.document.querySelectorAll("[aria-live]"))) {
          new host.MutationObserver(() => {
            const value = (live.textContent ?? "").trim();
            if (value === "") return;
            const log = host.__c1aOfflineLog?.live ?? [];
            if (log[log.length - 1] !== value) {
              log.push(value);
              host.__c1aOfflineLog!.live = log;
            }
          }).observe(live, { childList: true, characterData: true, subtree: true });
        }
      });
      offline = true;
      for (const pair of pairs) pair.server.close();
      pairs.clear();
      await offlinePage.waitForFunction(
        () => document.querySelector('[data-testid="doc-connection"]')?.textContent !== "Connected",
        null,
        { timeout: 10_000 },
      );
      await offlinePage.waitForTimeout(250);
      await typeBurst(offlinePage, "local", 140, 180);
      await typeBurst(onlinePage.page, "remote", 140, 180);
      await offlinePage.waitForFunction(
        () => document.querySelector('[data-testid="doc-save"]')?.textContent === "Unsaved changes",
        null,
        { timeout: 10_000 },
      );
      const offlinePair = await offlinePage.evaluate(() => ({
        connection: document.querySelector('[data-testid="doc-connection"]')?.textContent,
        save: document.querySelector('[data-testid="doc-save"]')?.textContent,
      }));
      assert.equal(offlinePair.connection, "Offline");
      assert.equal(offlinePair.save, "Unsaved changes");
      assert.equal(offlinePair.save.includes("Saving"), false, "offline never shows Saving");
      await offlinePage.waitForTimeout(3_000);
      const offlineLog = await offlinePage.evaluate(() => {
        const host = globalThis as unknown as {
          __c1aOfflineLog?: { connection: string[]; live: string[] };
        };
        return host.__c1aOfflineLog ?? { connection: [], live: [] };
      });
      assert.deepEqual(
        offlineLog.connection,
        ["Offline"],
        `offline connection label stayed stable: ${JSON.stringify(offlineLog.connection)}`,
      );
      assert.equal(
        offlineLog.live.filter((value) => value.includes("Connection lost")).length <= 1,
        true,
        `offline announcement was not repeated: ${JSON.stringify(offlineLog.live)}`,
      );
      assert.equal(
        offlineRetries.length >= 2 && offlineRetries.length <= 5,
        true,
        `reconnect attempts backed off instead of spamming: ${offlineRetries.length}`,
      );
      const retryGaps = offlineRetries.slice(1).map((value, index) => value - offlineRetries[index]!);
      assert.equal(
        retryGaps.some((gap) => gap >= 700),
        true,
        `reconnect attempt gap grew: ${JSON.stringify(retryGaps)}`,
      );
      await waitParagraphs(onlinePage.page, ["Offline: ", "Online: remote"], 15_000);
      offline = false;
      await offlinePage.waitForFunction(
        () =>
          document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
          document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
        null,
        { timeout: 20_000 },
      );
      await waitParagraphs(onlinePage.page, ["Offline: local", "Online: remote"], 20_000);
      await waitParagraphs(offlinePage, ["Offline: local", "Online: remote"], 20_000);
      const offlineStored = await draftState(database, offlineId);
      assert.deepEqual(paragraphTexts(offlineStored.state), ["Offline: local", "Online: remote"]);
      await offlineContext.close();
      await onlinePage.context.close();

      const statusState = okState(rawState([heading(nodeIdOf(31), "Estados"), paragraph(nodeIdOf(32), "Status: ")]));
      const statusId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state: statusState,
        title: "C1a status",
      });
      const statusPage = await openEditor({ browser, origin: uiUrl, artifactId: statusId, cookie: ownerCookie });
      await statusPage.page.evaluate(() => {
        const host = globalThis as unknown as {
          __c1aStatusLog?: { save: string[]; live: string[] };
          MutationObserver: typeof MutationObserver;
          document: BrowserDocument;
        };
        host.__c1aStatusLog = { save: [], live: [] };
        const saveNode = host.document.querySelector('[data-testid="doc-save"]');
        if (saveNode !== null) {
          new host.MutationObserver(() => {
            const value = saveNode.textContent ?? "";
            const log = host.__c1aStatusLog?.save ?? [];
            if (log[log.length - 1] !== value) {
              log.push(value);
              host.__c1aStatusLog!.save = log;
            }
          }).observe(saveNode, { childList: true, characterData: true, subtree: true });
        }
        for (const live of Array.from(host.document.querySelectorAll("[aria-live]"))) {
          new host.MutationObserver(() => {
            const value = (live.textContent ?? "").trim();
            if (value === "") return;
            const log = host.__c1aStatusLog?.live ?? [];
            if (log[log.length - 1] !== value) {
              log.push(value);
              host.__c1aStatusLog!.live = log;
            }
          }).observe(live, { childList: true, characterData: true, subtree: true });
        }
      });
      await placeCaretAtEnd(statusPage.page, nodeIdOf(32));
      await typeBurst(statusPage.page, "abcdefghijklmnopqrstuvwxyz1", 60, 120);
      await waitSaved(statusPage.page, 20_000);
      await statusPage.page.waitForTimeout(800);
      const log = await statusPage.page.evaluate(() => {
        const host = globalThis as unknown as { __c1aStatusLog?: { save: string[]; live: string[] } };
        return host.__c1aStatusLog ?? { save: [], live: [] };
      });
      assert.equal(
        log.save.filter((value) => value === "Saving…" || value === "Saved").length <= 4,
        true,
        `save label did not churn: ${JSON.stringify(log.save)}`,
      );
      assert.equal(
        log.live.some((value) => value.includes("Saving")),
        false,
        `normal typing did not announce Saving in aria-live: ${JSON.stringify(log.live)}`,
      );
      await statusPage.context.close();

      const controlsState = okState(
        rawState([
          heading(nodeIdOf(41), "Controles"),
          paragraph(nodeIdOf(42), "Primero: "),
          paragraph(nodeIdOf(43), "Segundo: "),
          paragraph(nodeIdOf(45), "Cuarto: "),
        ]),
      );
      const controlsId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state: controlsState,
        title: "C1a controlled editing",
      });
      const ca = await openEditor({ browser, origin: uiUrl, artifactId: controlsId, cookie: ownerCookie });
      const cb = await openEditor({ browser, origin: uiUrl, artifactId: controlsId, cookie: editorCookie });
      await placeCaretAtEnd(ca.page, nodeIdOf(43));
      await ca.page.getByRole("button", { name: "Text style" }).click();
      await ca.page.getByRole("menuitem", { name: "Heading 2" }).click();
      await ca.page.waitForFunction(
        () => document.querySelector(".doc-editor-content h2")?.textContent === "Segundo: ",
        null,
        { timeout: 15_000 },
      );
      await cb.page.waitForFunction(
        () => document.querySelector(".doc-editor-content h2")?.textContent === "Segundo: ",
        null,
        { timeout: 15_000 },
      );
      assert.equal(
        await ca.page.evaluate(
          (nodeId) => document.querySelector(`.doc-editor-content [data-node-id="${nodeId}"]`)?.textContent,
          nodeIdOf(42),
        ),
        "Primero: ",
        "toolbar conversion changed only the cursor block",
      );

      await placeCaretAtEnd(ca.page, nodeIdOf(43));
      await ca.page.keyboard.press("Enter");
      await ca.page.keyboard.type("/heading 3");
      await ca.page.waitForSelector("[data-doc-slash-menu]", { timeout: 5_000 });
      await ca.page.keyboard.press("Enter");
      await ca.page.keyboard.type("Nuevo bloque");
      await ca.page.waitForFunction(
        () => document.querySelector(".doc-editor-content h3")?.textContent === "Nuevo bloque",
        null,
        { timeout: 15_000 },
      );
      await cb.page.waitForFunction(
        () => document.querySelector(".doc-editor-content h3")?.textContent === "Nuevo bloque",
        null,
        { timeout: 15_000 },
      );

      await placeCaretAtEnd(ca.page, nodeIdOf(42));
      await ca.page.keyboard.type("local");
      await waitParagraphs(cb.page, ["Primero: local", "Cuarto: "], 20_000);
      await placeCaretAtEnd(cb.page, nodeIdOf(45));
      await cb.page.keyboard.type("remoto");
      await waitParagraphs(ca.page, ["Primero: local", "Cuarto: remoto"], 20_000);
      await ca.page.getByRole("button", { name: "Undo", exact: true }).click();
      await waitParagraphs(ca.page, ["Primero: ", "Cuarto: remoto"], 20_000);
      await waitParagraphs(cb.page, ["Primero: ", "Cuarto: remoto"], 20_000);
      await waitSaved(ca.page, 20_000);
      await waitSaved(cb.page, 20_000);

      const controlsStored = await draftState(database, controlsId);
      const storedBlocks = controlsStored.state.doc.content.map((node) => ({
        type: node.type,
        level: node.type === "heading" ? node.attrs.level : null,
        text:
          "content" in node && Array.isArray(node.content)
            ? node.content.map((child) => (child.type === "text" ? child.text : "")).join("")
            : "",
      }));
      assert.deepEqual(storedBlocks, [
        { type: "heading", level: 1, text: "Controles" },
        { type: "paragraph", level: null, text: "Primero: " },
        { type: "heading", level: 2, text: "Segundo: " },
        { type: "heading", level: 3, text: "Nuevo bloque" },
        { type: "paragraph", level: null, text: "Cuarto: remoto" },
      ]);
      await ca.page.reload({ waitUntil: "domcontentloaded" });
      await ca.page.waitForSelector(".doc-editor-content");
      await ca.page.waitForFunction(
        () =>
          document.querySelector(".doc-editor-content h2")?.textContent === "Segundo: " &&
          document.querySelector(".doc-editor-content h3")?.textContent === "Nuevo bloque" &&
          Array.from(document.querySelectorAll(".doc-editor-content > p")).some(
            (node) => node.textContent === "Cuarto: remoto",
          ),
        null,
        { timeout: 20_000 },
      );
      await ca.context.close();
      await cb.context.close();

      const startKey = `d2-start-${randomUUID()}`;
      const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
        title: "D2 desde MCP",
        kind: "doc",
        outline: [{ label: "Reserva humana" }, { label: "Entrega posterior" }],
        idempotencyKey: startKey,
      });
      const d2ArtifactId = String(started.artifactId);
      const d2SessionId = String(started.sessionId);
      const d2Reservations = started.reservations as { id: string; label: string }[];
      assert.equal(d2Reservations.length, 2);
      const d2 = await openEditor({ browser, origin: uiUrl, artifactId: d2ArtifactId, cookie: ownerCookie });
      await d2.page.waitForFunction(
        (reservationId) => {
          const node = document.querySelector(`.doc-editor-content [data-node-id="${reservationId}"]`);
          return (
            node?.getAttribute("data-reservation-state") === "pending" &&
            (node.textContent ?? "").includes("Agent is working: Reserva humana")
          );
        },
        d2Reservations[0]!.id,
        { timeout: 20_000 },
      );
      const reservationParagraph = d2.page.locator(`.doc-editor-content [data-node-id="${d2Reservations[0]!.id}"]`);
      await reservationParagraph.click();
      await d2.page.keyboard.press("End");
      await d2.page.keyboard.type("editable a mano");
      await waitSaved(d2.page, 20_000);
      const afterHumanEdit = await draftState(database, d2ArtifactId);
      const humanEditedState = JSON.stringify(afterHumanEdit.state);
      assert.equal(humanEditedState.includes("editable a mano"), true);
      assert.equal(humanEditedState.includes("[!pending] Reserva humana"), false);
      const delivery = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId: d2ArtifactId,
        baseSeq: afterHumanEdit.seq,
        idempotencyKey: `d2-delivery-${randomUUID()}`,
        ops: [
          {
            op: "replace_markdown",
            node: { nodeId: d2Reservations[1]!.id },
            markdown: "Entrega posterior desde MCP.\n",
          },
        ],
        generation: { sessionId: d2SessionId, close: true },
      });
      assert.equal(delivery.replayed, false);
      await d2.page.waitForFunction(
        () =>
          Array.from(document.querySelectorAll(".doc-editor-content > p")).some(
            (node) => node.textContent === "Entrega posterior desde MCP.",
          ),
        null,
        { timeout: 20_000 },
      );
      await d2.page.reload({ waitUntil: "domcontentloaded" });
      await d2.page.waitForSelector(".doc-editor-content");
      await d2.page.waitForFunction(
        (reservationId) =>
          document.querySelector(`.doc-editor-content [data-node-id="${reservationId}"]`)?.textContent ===
            "editable a mano" &&
          Array.from(document.querySelectorAll(".doc-editor-content > p")).some(
            (node) => node.textContent === "Entrega posterior desde MCP.",
          ),
        d2Reservations[0]!.id,
        { timeout: 20_000 },
      );
      const afterDelivery = await draftState(database, d2ArtifactId);
      const deliveredState = JSON.stringify(afterDelivery.state);
      assert.equal(deliveredState.includes("editable a mano"), true);
      assert.equal(deliveredState.includes("Entrega posterior desde MCP."), true);
      assert.equal(deliveredState.includes("[!pending] Entrega posterior"), false);
      assert.equal(deliveredState.includes("[!pending] Reserva humana"), false);
      await d2.context.close();
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "D2 reservations render accessible state, human edits replace placeholders, and readers see the updated authorized document",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "D2 Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "D2 Editor" });
      const readerAccount = await seedTrustedAccount(database, { name: "D2 Reader" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const readerCookie = await signInTrustedAccount(apiUrl, uiUrl, readerAccount);

      const waitDraft = async (
        artifactId: string,
        predicate: (state: DocState) => boolean,
        timeout = 20_000,
      ): Promise<{ seq: number; state: DocState }> => {
        const deadline = Date.now() + timeout;
        for (;;) {
          const row = await draftState(database, artifactId);
          if (predicate(row.state)) return row;
          if (Date.now() > deadline)
            throw new Error(
              `draft state did not converge for ${artifactId}: ${JSON.stringify(row.state).slice(0, 900)}`,
            );
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      };
      const manualState = okState(
        rawState([
          heading(nodeIdOf(61), "Manual"),
          paragraph(nodeIdOf(62), "[!pending] Reserva humana"),
          paragraph(nodeIdOf(63), "Borrador manual visible"),
        ]),
      );
      const manualId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state: manualState,
        title: "Manual literal",
      });
      const manualEditor = await openEditor({
        browser,
        origin: uiUrl,
        artifactId: manualId,
        cookie: ownerCookie,
      });
      const literalSelector = `.doc-editor-content [data-node-id="${nodeIdOf(62)}"]`;
      await manualEditor.page.waitForFunction(
        (selector) => document.querySelector(selector)?.textContent === "[!pending] Reserva humana",
        literalSelector,
        { timeout: 20_000 },
      );
      const literalBefore = await manualEditor.page.evaluate((selector) => {
        const node = document.querySelector(selector);
        return {
          state: node?.getAttribute("data-reservation-state") ?? null,
          reservation: node?.getAttribute("data-reservation-id") ?? null,
          inner: node?.innerText ?? "",
        };
      }, literalSelector);
      assert.deepEqual(literalBefore, { state: null, reservation: null, inner: "[!pending] Reserva humana" });
      await manualEditor.page.locator(literalSelector).click();
      await manualEditor.page.keyboard.press("End");
      await manualEditor.page.keyboard.type(" x");
      await waitSaved(manualEditor.page, 20_000);
      await waitDraft(manualId, (state) => paragraphTexts(state).includes("[!pending] Reserva humana x"));
      const manualAfter = await draftState(database, manualId);
      assert.equal(paragraphTexts(manualAfter.state).includes("[!pending] Reserva humana x"), true);
      await manualEditor.context.close();

      const mcpToken = await earnToken({
        baseUrl: apiUrl,
        origin: uiUrl,
        cookie: ownerCookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: uiUrl }),
      });
      const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
        title: "Reservas D2",
        kind: "doc",
        outline: [{ label: "Reserva humana" }, { label: "Entrega posterior" }, { label: "SECRETO-PENDIENTE" }],
        idempotencyKey: `reservations-start-${randomUUID()}`,
      });
      const d2ArtifactId = String(started.artifactId);
      const d2SessionId = String(started.sessionId);
      const reservations = started.reservations as { id: string; label: string }[];
      assert.equal(reservations.length, 3);
      const intent = await callMcp(apiUrl, mcpToken, "artifact_generation_update", {
        artifactId: d2ArtifactId,
        idempotencyKey: `reservations-intent-${randomUUID()}`,
        mutation: { kind: "intent", intent: { label: "NOTA-PRIVADA", reservationId: reservations[0]!.id } },
      });
      assert.equal(intent.error, undefined);

      const d2 = await openEditor({
        browser,
        origin: uiUrl,
        artifactId: d2ArtifactId,
        cookie: ownerCookie,
      });
      const reservationId = reservations[0]!.id;
      await d2.page.waitForFunction(
        (id) => {
          const node = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
          return (
            node?.getAttribute("data-reservation-state") === "pending" &&
            node?.getAttribute("data-reservation-id") === id &&
            (node.innerText ?? "").includes("Agent is writing: Reserva humana") &&
            (node.innerText ?? "").includes("[!pending]") === false
          );
        },
        reservationId,
        { timeout: 20_000 },
      );
      const reservationNode = d2.page.locator(`.doc-editor-content [data-node-id="${reservationId}"]`);
      await reservationNode.click();
      await d2.page.keyboard.press("End");
      await d2.page.keyboard.type("Notas humanas");
      await waitSaved(d2.page, 20_000);
      await d2.page.waitForFunction(
        (id) => document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Notas humanas",
        reservationId,
        { timeout: 20_000 },
      );
      const humanEdit = await d2.page.evaluate((id) => {
        const node = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
        return {
          state: node?.getAttribute("data-reservation-state") ?? null,
          text: node?.textContent ?? "",
          inner: node?.innerText ?? "",
        };
      }, reservationId);
      assert.deepEqual(humanEdit, { state: null, text: "Notas humanas", inner: "Notas humanas" });

      const deadline = Date.now() + 20_000;
      let reconciled: Record<string, unknown> = {};
      while (Date.now() < deadline) {
        const liveResponse = await fetch(`${apiUrl}/api/artifacts/${d2ArtifactId}/generation/live?tab=main`, {
          headers: { cookie: ownerCookie },
          signal: AbortSignal.timeout(10_000),
        });
        assert.equal(liveResponse.status, 200);
        const live = (await liveResponse.json()) as {
          generation?: { currentIntent?: unknown; reservations?: { id: string; state: string }[] };
        };
        const row = live.generation?.reservations?.find((entry) => entry.id === reservationId);
        reconciled = { state: row?.state ?? null, intent: live.generation?.currentIntent ?? null };
        if (row?.state === "withdrawn" && live.generation?.currentIntent === null) break;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      assert.deepEqual(reconciled, { state: "withdrawn", intent: null });

      const nodeTextOf = (state: DocState, nodeId: string): string => {
        const node = state.doc.content.find((entry) => entry.attrs.nodeId === nodeId);
        if (node === undefined || !("content" in node) || !Array.isArray(node.content)) return "";
        return node.content.map((child) => (child.type === "text" ? child.text : "")).join("");
      };
      const humanEdited = await waitDraft(
        d2ArtifactId,
        (state) => nodeTextOf(state, reservationId) === "Notas humanas",
      );
      assert.equal(nodeTextOf(humanEdited.state, reservationId), "Notas humanas");
      assert.equal(nodeTextOf(humanEdited.state, reservationId).includes("[!pending]"), false);

      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'reader'), ($4, $2, $3, 'reader')`,
        [d2ArtifactId, readerAccount.userId, ownerAccount.userId, manualId],
      );
      const readerDocument = async (artifactId: string): Promise<Record<string, unknown>> => {
        const response = await fetch(`${apiUrl}/api/artifacts/${artifactId}/document`, {
          headers: { cookie: readerCookie },
          signal: AbortSignal.timeout(10_000),
        });
        assert.equal(response.status, 200);
        return (await response.json()) as Record<string, unknown>;
      };
      const d2ReaderBody = await readerDocument(d2ArtifactId);
      const d2ReaderJson = JSON.stringify(d2ReaderBody);
      assert.equal(d2ReaderBody.formatVersion, 2);
      assert.equal(d2ReaderBody.readOnly, true);
      assert.equal(d2ReaderJson.includes("Notas humanas"), true);
      assert.equal(d2ReaderJson.includes("Entrega posterior"), false);
      assert.equal(d2ReaderJson.includes("SECRETO-PENDIENTE"), false);
      assert.equal(d2ReaderJson.includes("NOTA-PRIVADA"), false);
      const manualReaderBody = await readerDocument(manualId);
      assert.equal(manualReaderBody.formatVersion, 2);
      const manualReaderDoc = manualReaderBody.doc as {
        content: { attrs?: { nodeId?: string }; content?: { type?: string; text?: string }[] }[];
      };
      const manualLiteralReader = manualReaderDoc.content.find((node) => node.attrs?.nodeId === nodeIdOf(62));
      assert.equal(
        (manualLiteralReader?.content ?? []).map((child) => (child.type === "text" ? (child.text ?? "") : "")).join(""),
        "[!pending] Reserva humana x",
      );
      assert.equal(
        manualReaderDoc.content.some((node) =>
          (node.content ?? []).some((child) => child.text === "Borrador manual visible"),
        ),
        true,
      );

      const linkResponse = await fetch(`${apiUrl}/api/artifacts/${d2ArtifactId}/links`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: uiUrl, cookie: ownerCookie },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(10_000),
      });
      assert.equal(linkResponse.status, 201);
      const link = (await linkResponse.json()) as { id: string; token: string };
      const publicLiveResponse = await fetch(`${apiUrl}/api/share/${link.token}/generation`, {
        signal: AbortSignal.timeout(10_000),
      });
      assert.equal(publicLiveResponse.status, 200);
      const publicLiveText = await publicLiveResponse.text();
      assert.equal(publicLiveText.includes("Notas humanas"), false);
      assert.equal(publicLiveText.includes("SECRETO-PENDIENTE"), false);
      assert.equal(publicLiveText.includes("NOTA-PRIVADA"), false);
      const revoked = await fetch(`${apiUrl}/api/artifacts/${d2ArtifactId}/links/${link.id}`, {
        method: "DELETE",
        headers: { origin: uiUrl, cookie: ownerCookie, "content-type": "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      assert.equal(revoked.status, 200);

      const readerContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const separator = readerCookie.indexOf("=");
      await readerContext.addCookies([
        {
          name: readerCookie.slice(0, separator),
          value: readerCookie.slice(separator + 1),
          domain: "127.0.0.1",
          path: "/",
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      const readerPage = await readerContext.newPage();
      const failedStatuses: number[] = [];
      readerPage.on("response", (response) => {
        if (response.status() >= 400) failedStatuses.push(response.status());
      });
      await readerPage.goto(`${uiUrl}/edit/${d2ArtifactId}`, { waitUntil: "domcontentloaded" });
      await readerPage.waitForSelector(".doc-editor-content", { timeout: 20_000 });
      await readerPage.waitForFunction(
        () => {
          const editor = document.querySelector(".doc-editor-content");
          return (
            editor?.getAttribute("role") === "document" &&
            editor?.getAttribute("aria-readonly") === "true" &&
            (editor.textContent ?? "").includes("Notas humanas")
          );
        },
        null,
        { timeout: 20_000 },
      );
      const readerView = await readerPage.evaluate(() => {
        const editor = document.querySelector(".doc-editor-content");
        return {
          shell: document.querySelector("[data-doc-editor]") !== null,
          text: editor?.textContent ?? "",
          inner: editor?.innerText ?? "",
        };
      });
      assert.equal(readerView.shell, true);
      assert.equal(readerView.inner.includes("Notas humanas"), true);
      assert.equal(readerView.inner.includes("[!pending]"), false);
      assert.equal(readerView.inner.includes("SECRETO-PENDIENTE"), false);
      assert.equal(readerView.inner.includes("Entrega posterior"), false);
      assert.deepEqual(failedStatuses, []);
      await readerContext.close();

      const delivery = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId: d2ArtifactId,
        baseSeq: humanEdited.seq,
        idempotencyKey: `reservations-delivery-${randomUUID()}`,
        ops: [
          {
            op: "replace_markdown",
            node: { nodeId: reservations[1]!.id },
            markdown: "Entrega posterior desde MCP.\n",
          },
        ],
        generation: { sessionId: d2SessionId, close: true },
      });
      assert.equal(delivery.replayed, false);
      const closed = await draftState(database, d2ArtifactId);
      const closedJson = JSON.stringify(closed.state);
      assert.equal(closedJson.includes("Notas humanas"), true);
      assert.equal(closedJson.includes("Entrega posterior desde MCP."), true);
      assert.equal(closedJson.includes("SECRETO-PENDIENTE"), false);
      assert.equal(closedJson.includes("[!pending] Reserva humana"), false);
      await d2.page.reload({ waitUntil: "domcontentloaded" });
      await d2.page.waitForSelector(".doc-editor-content");
      await d2.page.waitForFunction(
        (id) =>
          document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Notas humanas" &&
          Array.from(document.querySelectorAll(".doc-editor-content > p")).some(
            (node) => node.textContent === "Entrega posterior desde MCP.",
          ),
        reservationId,
        { timeout: 20_000 },
      );
      await d2.context.close();
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

type MenuMetrics = {
  found: boolean;
  top: number;
  bottom: number;
  left: number;
  right: number;
  vw: number;
  vh: number;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  items: string[];
};

const readMenuMetrics = (page: Page, label: string): Promise<MenuMetrics> =>
  page.evaluate((name) => {
    const menu = document.querySelector(`[role="menu"][aria-label="${name}"]`);
    if (menu === null) {
      return {
        found: false,
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        vw: window.innerWidth,
        vh: window.innerHeight,
        scrollTop: 0,
        scrollHeight: 0,
        clientHeight: 0,
        items: [],
      };
    }
    const rect = menu.getBoundingClientRect();
    return {
      found: true,
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right,
      vw: window.innerWidth,
      vh: window.innerHeight,
      scrollTop: menu.scrollTop,
      scrollHeight: menu.scrollHeight,
      clientHeight: menu.clientHeight,
      items: Array.from(menu.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent?.trim() ?? ""),
    };
  }, label);

const assertMenuFitsViewport = async (page: Page, label: string, context: string): Promise<MenuMetrics> => {
  const metrics = await readMenuMetrics(page, label);
  assert.equal(metrics.found, true, `${context}: menu "${label}" is rendered`);
  assert.ok(metrics.top >= -0.5, `${context}: menu top ${metrics.top} is inside viewport`);
  assert.ok(metrics.bottom <= metrics.vh + 0.5, `${context}: menu bottom ${metrics.bottom} within ${metrics.vh}`);
  assert.ok(metrics.left >= -0.5, `${context}: menu left ${metrics.left} is inside viewport`);
  assert.ok(metrics.right <= metrics.vw + 0.5, `${context}: menu right ${metrics.right} within ${metrics.vw}`);
  return metrics;
};

const itemRectOf = (page: Page, label: string, itemName: string) =>
  page.evaluate(
    ({ menuLabel, itemLabel }) => {
      const menu = document.querySelector(`[role="menu"][aria-label="${menuLabel}"]`);
      if (menu === null) return null;
      const item = Array.from(menu.querySelectorAll('[role="menuitem"]')).find(
        (candidate) => candidate.textContent?.trim() === itemLabel,
      );
      if (item === undefined) return null;
      const menuRect = menu.getBoundingClientRect();
      const rect = item.getBoundingClientRect();
      return {
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
        menuTop: menuRect.top,
        menuBottom: menuRect.bottom,
        menuLeft: menuRect.left,
        menuRight: menuRect.right,
      };
    },
    { menuLabel: label, itemLabel: itemName },
  );

const scrollMenuByTouch = async (
  cdp: Awaited<ReturnType<BrowserContext["newCDPSession"]>>,
  page: Page,
  label: string,
  yDistance: number,
): Promise<void> => {
  const menu = page.getByRole("menu", { name: label });
  const box = await menu.boundingBox();
  assert.ok(box, `menu "${label}" has a box for touch scrolling`);
  const viewport = page.viewportSize();
  const x = Math.round(box.x + box.width / 2);
  const minY = 16;
  const maxY = Math.round((viewport?.height ?? box.y + box.height) - 16);
  const startY = Math.round(Math.min(Math.max(box.y + box.height - 16, minY), maxY));
  const endY = Math.round(Math.min(Math.max(startY + yDistance, minY), maxY));
  const steps = 6;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y: startY, id: 1 }],
  });
  for (let step = 1; step <= steps; step += 1) {
    const y = Math.round(startY + ((endY - startY) * step) / steps);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x, y, id: 1 }],
    });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => resolve());
        });
      }),
  );
};

const tapBlockEnd = async (locator: Locator): Promise<void> => {
  const box = await locator.boundingBox();
  if (box === null) await locator.tap();
  else await locator.tap({ position: { x: Math.max(8, box.width - 6), y: Math.min(box.height / 2, 20) } });
  await locator.page().waitForTimeout(120);
};

test(
  "C1b mobile controls keep the block menu inside the viewport with scroll and expose + without hover on touch",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "C1b Mobile Owner" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const viewports = [
        { name: "320", width: 320, height: 568 },
        { name: "390x844", width: 390, height: 844 },
        { name: "landscape", width: 844, height: 390 },
      ];
      const labels = ["Primero", "Segundo", "Tercero", "Cuarto", "Quinto"];
      for (let index = 5; index < 15; index += 1) labels.push(`Bloque ${index + 1}`);

      for (const viewport of viewports) {
        const ids = labels.map((_, index) => nodeIdOf(100 + index));
        const state = okState(rawState(labels.map((label, index) => paragraph(ids[index]!, label))));
        const artifactId = await seedArtifact(database.pool, {
          ownerId: ownerAccount.userId,
          editorId: ownerAccount.userId,
          state,
          title: `C1b mobile ${viewport.name}`,
        });
        const { context, page } = await openEditor({
          browser,
          origin: uiUrl,
          artifactId,
          cookie: ownerCookie,
          viewport: { width: viewport.width, height: viewport.height },
          touch: true,
        });
        const cdp = await context.newCDPSession(page);
        try {
          const insertButton = page.getByRole("button", { name: "Insert block below" });
          await insertButton.waitFor({ state: "visible", timeout: 8_000 });
          const handle = page.getByRole("button", { name: /^Block actions:/ });
          await handle.waitFor({ state: "visible", timeout: 8_000 });

          const layout = await page.evaluate(() => {
            const first = document.querySelector(".doc-editor-content [data-node-id]");
            const buttons = Array.from(document.querySelectorAll(".doc-gutter-button"));
            const gutter = document.querySelector(".doc-gutter");
            const scrollerRect = document.querySelector(".doc-editor-scroller")?.getBoundingClientRect();
            const blockRects = Array.from(document.querySelectorAll(".doc-editor-content > *"))
              .map((node) => {
                const b = node.getBoundingClientRect();
                if (scrollerRect === undefined) return b;
                const top = Math.max(b.top, scrollerRect.top);
                const bottom = Math.min(b.bottom, scrollerRect.bottom);
                const left = Math.max(b.left, scrollerRect.left);
                const right = Math.min(b.right, scrollerRect.right);
                return bottom <= top || right <= left ? null : { top, bottom, left, right };
              })
              .filter((rect) => rect !== null);
            const overlapsText = buttons.some((button) => {
              const r = button.getBoundingClientRect();
              return blockRects.some(
                (b) => !(r.right <= b.left || r.left >= b.right || r.bottom <= b.top || r.top >= b.bottom),
              );
            });
            return {
              scrollWidth: document.documentElement.scrollWidth,
              clientWidth: document.documentElement.clientWidth,
              innerWidth: window.innerWidth,
              firstLeft: first?.getBoundingClientRect().left ?? 0,
              gutterRight: Math.max(...buttons.map((button) => button.getBoundingClientRect().right)),
              gutterPosition: gutter === null ? null : window.getComputedStyle(gutter).position,
              overlapsText,
            };
          });
          assert.ok(
            layout.scrollWidth <= viewport.width,
            `${viewport.name}: no horizontal page overflow (${layout.scrollWidth} <= ${viewport.width})`,
          );
          assert.equal(layout.overlapsText, false, `${viewport.name}: gutter buttons do not overlap block text`);
          if (layout.gutterPosition !== "fixed") {
            assert.ok(
              layout.gutterRight <= layout.firstLeft + 0.5,
              `${viewport.name}: side gutter buttons (right ${layout.gutterRight}) stay left of block text (left ${layout.firstLeft})`,
            );
          }

          await tapBlockEnd(page.locator(`.doc-editor-content [data-node-id="${ids[1]}"]`));
          await page.getByRole("button", { name: "Insert block below" }).tap();
          const insertMenu = page.getByRole("menu", { name: "Insert block below" });
          await insertMenu.waitFor({ state: "visible", timeout: 5_000 });
          await assertMenuFitsViewport(page, "Insert block below", `${viewport.name} insert menu`);
          await insertMenu.getByRole("menuitem", { name: "Heading 2" }).tap();
          await page.waitForFunction(() => document.querySelector(".doc-editor-content h2") !== null, null, {
            timeout: 5_000,
          });
          const focusedAfterInsert = await page.evaluate(() => {
            const editor = document.querySelector(".doc-editor-content");
            return document.activeElement === editor;
          });
          assert.equal(focusedAfterInsert, true, `${viewport.name}: focus lands in the editor after + insert`);
          await page.keyboard.type("Nuevo");
          await page.waitForFunction(
            () => document.querySelector(".doc-editor-content h2")?.textContent === "Nuevo",
            null,
            { timeout: 5_000 },
          );
          const order = await page.evaluate(() =>
            Array.from(document.querySelectorAll(".doc-editor-content > *")).map(
              (node) => `${node.getAttribute("data-node-id")}:${node.textContent ?? ""}`,
            ),
          );
          const segundoIndex = order.findIndex((entry) => entry.endsWith(":Segundo"));
          assert.ok(segundoIndex >= 0, `${viewport.name}: insert kept the source block`);
          assert.equal(
            order[segundoIndex + 1]?.endsWith(":Nuevo"),
            true,
            `${viewport.name}: + inserts the new block after the selected block`,
          );

          const firstBlock = page.locator(`.doc-editor-content [data-node-id="${ids[0]}"]`);
          await tapBlockEnd(firstBlock);
          const selectionBefore = await page.evaluate(() => {
            const selection = window.getSelection();
            return {
              text: selection?.anchorNode?.textContent ?? null,
              offset: selection?.anchorOffset ?? 0,
            };
          });
          await handle.focus();
          await page.keyboard.press("Enter");
          const blockMenu = page.getByRole("menu", { name: "Block actions" });
          await blockMenu.waitFor({ state: "visible", timeout: 5_000 });
          const firstMetrics = await assertMenuFitsViewport(page, "Block actions", `${viewport.name} first block`);
          assert.ok(firstMetrics.items.includes("Delete block"), `${viewport.name}: block menu offers Delete block`);
          assert.ok(firstMetrics.items.includes("Select block"), `${viewport.name}: block menu offers Select block`);
          const scrollerTopBefore = await page.evaluate(
            () => (document.querySelector(".doc-editor-scroller") as unknown as { scrollTop: number }).scrollTop,
          );
          for (let step = 0; step < 20; step += 1) {
            const activeText = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
            if (activeText === "Delete block") break;
            await page.keyboard.press("ArrowDown");
            await page.waitForFunction(
              (previous) => (document.activeElement?.textContent?.trim() ?? "") !== previous,
              activeText,
              { timeout: 1_000 },
            );
          }
          const endState = await page.evaluate(() => {
            const active = document.activeElement;
            const menu = document.querySelector('[role="menu"][aria-label="Block actions"]');
            const activeRect = active?.getBoundingClientRect();
            const menuRect = menu?.getBoundingClientRect();
            const scroller = document.querySelector(".doc-editor-scroller") as unknown as { scrollTop: number };
            return {
              activeText: active?.textContent?.trim() ?? "",
              activeTop: activeRect?.top ?? 0,
              activeBottom: activeRect?.bottom ?? 0,
              menuTop: menuRect?.top ?? 0,
              menuBottom: menuRect?.bottom ?? 0,
              scrollTop: menu?.scrollTop ?? 0,
              scrollHeight: menu?.scrollHeight ?? 0,
              clientHeight: menu?.clientHeight ?? 0,
              scrollerTop: scroller.scrollTop,
              vh: window.innerHeight,
            };
          });
          assert.equal(
            endState.activeText,
            "Delete block",
            `${viewport.name}: keyboard navigation focuses Delete block`,
          );
          assert.ok(
            endState.activeTop >= endState.menuTop - 0.5 && endState.activeBottom <= endState.menuBottom + 0.5,
            `${viewport.name}: Delete block is scrolled into the visible menu (${JSON.stringify(endState)})`,
          );
          assert.ok(
            endState.activeBottom <= viewport.height + 0.5 && endState.activeTop >= -0.5,
            `${viewport.name}: Delete block is inside the viewport (${JSON.stringify({ endState, firstMetrics })})`,
          );
          assert.ok(
            Math.abs(endState.scrollerTop - scrollerTopBefore) <= 0.5,
            `${viewport.name}: keyboard navigation inside the menu does not scroll the document (${endState.scrollerTop} vs ${scrollerTopBefore})`,
          );
          await page.keyboard.press("Escape");
          await page.waitForFunction(
            () => document.querySelector('[role="menu"][aria-label="Block actions"]') === null,
            null,
            { timeout: 5_000 },
          );
          const selectionAfter = await page.evaluate(() => {
            const selection = window.getSelection();
            return {
              text: selection?.anchorNode?.textContent ?? null,
              offset: selection?.anchorOffset ?? 0,
            };
          });
          assert.deepEqual(selectionAfter, selectionBefore, `${viewport.name}: Escape keeps the caret selection`);
          const focusAfterEscape = await page.evaluate(() => {
            const editor = document.querySelector(".doc-editor-content");
            return {
              inEditor: document.activeElement === editor,
              inBody: document.activeElement === document.body,
            };
          });
          assert.equal(focusAfterEscape.inBody, false, `${viewport.name}: Escape does not drop focus to body`);
          assert.equal(focusAfterEscape.inEditor, true, `${viewport.name}: Escape returns focus to the editor`);

          await firstBlock.tap();
          await handle.tap();
          await blockMenu.waitFor({ state: "visible", timeout: 5_000 });
          await blockMenu.getByRole("menuitem", { name: "Select block" }).tap();
          await page.waitForFunction(
            (nodeId) => document.querySelector(`[data-node-id="${nodeId}"]`)?.hasAttribute("data-selected-block"),
            ids[0],
            { timeout: 5_000 },
          );
          await page.keyboard.press("Escape");
          await page.waitForFunction(
            (nodeId) =>
              document.querySelector(`[data-node-id="${nodeId}"]`)?.hasAttribute("data-selected-block") === false,
            ids[0],
            { timeout: 5_000 },
          );

          const lastBlock = page.locator(`.doc-editor-content [data-node-id="${ids[14]}"]`);
          await tapBlockEnd(lastBlock);
          await handle.tap();
          await blockMenu.waitFor({ state: "visible", timeout: 5_000 });
          const lastMetrics = await assertMenuFitsViewport(page, "Block actions", `${viewport.name} last block`);
          const needsScroll = lastMetrics.scrollHeight > lastMetrics.clientHeight + 1;
          const beforeScroll = (await readMenuMetrics(page, "Block actions")).scrollTop;
          let deleteRect = await itemRectOf(page, "Block actions", "Delete block");
          let attempts = 0;
          while (
            deleteRect !== null &&
            (deleteRect.top < deleteRect.menuTop - 0.5 ||
              deleteRect.bottom > deleteRect.menuBottom + 0.5 ||
              deleteRect.bottom > viewport.height + 0.5) &&
            attempts < 12
          ) {
            await scrollMenuByTouch(cdp, page, "Block actions", -160);
            deleteRect = await itemRectOf(page, "Block actions", "Delete block");
            attempts += 1;
          }
          const afterScroll = await readMenuMetrics(page, "Block actions");
          if (needsScroll) {
            assert.ok(
              afterScroll.scrollTop > beforeScroll ||
                (deleteRect !== null && deleteRect.bottom <= deleteRect.menuBottom + 0.5),
              `${viewport.name}: touch scrolling reveals the lower block actions`,
            );
          }
          assert.ok(deleteRect !== null, `${viewport.name}: Delete block item exists`);
          assert.ok(
            deleteRect!.top >= deleteRect!.menuTop - 0.5 &&
              deleteRect!.bottom <= deleteRect!.menuBottom + 0.5 &&
              deleteRect!.bottom <= viewport.height + 0.5 &&
              deleteRect!.top >= -0.5,
            `${viewport.name}: Delete block is reachable inside the scrolled menu`,
          );
          await page.touchscreen.tap(
            Math.round((deleteRect!.left + deleteRect!.right) / 2),
            Math.round((deleteRect!.top + deleteRect!.bottom) / 2),
          );
          await page.waitForFunction(
            (nodeId) => document.querySelector(`.doc-editor-content [data-node-id="${nodeId}"]`) === null,
            ids[14],
            { timeout: 8_000 },
          );
          const afterDelete = await page.evaluate(() => {
            const editor = document.querySelector(".doc-editor-content");
            return {
              count: document.querySelectorAll(".doc-editor-content > *").length,
              editorFocused: document.activeElement === editor,
            };
          });
          assert.equal(afterDelete.count, 15, `${viewport.name}: deleting the last block removed exactly one block`);
          assert.equal(afterDelete.editorFocused, true, `${viewport.name}: focus returns to the editor after delete`);
        } finally {
          await context.close();
        }
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "C1b Enter in the title moves focus to the content and applying a style returns focus to the caret",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "C1b Focus Owner" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const titleId = nodeIdOf(701);
      const bodyId = nodeIdOf(702);
      const state = okState(
        rawState([heading(titleId, "Untitled document", 1, { titleLink: true }), paragraph(bodyId, "")]),
      );
      const artifactId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: ownerAccount.userId,
        state,
        title: "Untitled document",
      });
      const { context, page } = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: ownerCookie,
      });
      try {
        await page.waitForFunction(
          () => document.activeElement?.getAttribute("aria-label") === "Document title",
          null,
          {
            timeout: 5_000,
          },
        );
        await page.keyboard.type("Plan nuevo");
        await page.keyboard.press("Enter");
        await page.keyboard.type("Cuerpo tras Enter");
        await page.waitForFunction(
          (nodeId) =>
            document.querySelector(`.doc-editor-content [data-node-id="${nodeId}"]`)?.textContent ===
            "Cuerpo tras Enter",
          bodyId,
          { timeout: 5_000 },
        );
        const afterEnter = await page.evaluate(() => {
          const editor = document.querySelector(".doc-editor-content");
          return {
            editorFocused: document.activeElement === editor,
            selectionText: window.getSelection()?.anchorNode?.textContent ?? null,
          };
        });
        assert.equal(afterEnter.editorFocused, true, "Enter in the title moves focus to the editor");
        assert.ok(
          (afterEnter.selectionText ?? "").includes("Cuerpo tras Enter"),
          "the next keystrokes land in the paragraph",
        );
        await page.waitForFunction(
          () => document.querySelector(".doc-editor-content h1")?.textContent === "Plan nuevo",
          null,
          {
            timeout: 5_000,
          },
        );
        const titleInput = page.getByLabel("Document title");
        assert.equal(await titleInput.inputValue(), "Plan nuevo", "header shows the committed title");

        const body = page.locator(`.doc-editor-content [data-node-id="${bodyId}"]`);
        await body.click();
        await page.keyboard.press("End");
        await page.keyboard.type("!");
        await page.waitForFunction(
          (nodeId) =>
            document.querySelector(`.doc-editor-content [data-node-id="${nodeId}"]`)?.textContent ===
            "Cuerpo tras Enter!",
          bodyId,
          { timeout: 5_000 },
        );
        await page.getByRole("button", { name: /Text style/ }).click();
        const styleMenu = page.getByRole("menu", { name: "Text style" });
        await styleMenu.waitFor({ state: "visible", timeout: 5_000 });
        await styleMenu.getByRole("menuitem", { name: "Heading 2" }).click();
        await page.waitForFunction(
          (nodeId) => {
            const block = document.querySelector(`.doc-editor-content [data-node-id="${nodeId}"]`);
            return block?.tagName === "H2" && block.textContent === "Cuerpo tras Enter!";
          },
          bodyId,
          { timeout: 5_000 },
        );
        const afterStyle = await page.evaluate(() => {
          const editor = document.querySelector(".doc-editor-content");
          return {
            editorFocused: document.activeElement === editor,
            selectionText: window.getSelection()?.anchorNode?.textContent ?? null,
          };
        });
        assert.equal(afterStyle.editorFocused, true, "applying a style returns focus to the editor");
        assert.ok(
          (afterStyle.selectionText ?? "").includes("Cuerpo tras Enter!"),
          "applying a style keeps the caret in the block",
        );
        await page.keyboard.type(" Listo");
        await page.waitForFunction(
          (nodeId) =>
            document.querySelector(`.doc-editor-content [data-node-id="${nodeId}"]`)?.textContent ===
            "Cuerpo tras Enter! Listo",
          bodyId,
          { timeout: 5_000 },
        );
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "C1b editing the linked H1 updates the document title and a header rename updates the H1",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "C1b Title Owner" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const titleId = nodeIdOf(801);
      const bodyId = nodeIdOf(802);
      const state = okState(
        rawState([heading(titleId, "Titulo inicial", 1, { titleLink: true }), paragraph(bodyId, "Cuerpo")]),
      );
      const artifactId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: ownerAccount.userId,
        state,
        title: "Titulo inicial",
      });
      const storedTitle = async (): Promise<string> => {
        const rows = await database.pool.query<{ title: string }>(`select title from artifacts where id = $1`, [
          artifactId,
        ]);
        return rows.rows[0]?.title ?? "";
      };
      const waitStoredTitle = async (expected: string): Promise<void> => {
        const deadline = Date.now() + 8_000;
        let current = await storedTitle();
        while (current !== expected && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          current = await storedTitle();
        }
        assert.equal(current, expected, `stored artifact title becomes "${expected}"`);
      };
      const { context, page } = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: ownerCookie,
      });
      try {
        const titleInput = page.getByLabel("Document title");
        const h1 = page.locator(`.doc-editor-content [data-node-id="${titleId}"]`);
        await h1.click();
        await page.keyboard.press("End");
        await page.keyboard.type(" ampliado");
        await page.waitForFunction(
          () => document.querySelector(".doc-editor-content h1")?.textContent === "Titulo inicial ampliado",
          null,
          { timeout: 5_000 },
        );
        await page.waitForFunction(
          () =>
            (document.querySelector('input[aria-label="Document title"]') as unknown as { value: string } | null)
              ?.value === "Titulo inicial ampliado",
          null,
          { timeout: 5_000 },
        );
        assert.equal(await titleInput.inputValue(), "Titulo inicial ampliado", "header follows the edited H1");
        await waitStoredTitle("Titulo inicial ampliado");
        const afterH1 = await page.evaluate(() => {
          const editor = document.querySelector(".doc-editor-content");
          return {
            editorFocused: document.activeElement === editor,
            selectionText: window.getSelection()?.anchorNode?.textContent ?? null,
          };
        });
        assert.equal(afterH1.editorFocused, true, "editing the H1 keeps focus in the editor");
        assert.ok(
          (afterH1.selectionText ?? "").includes("Titulo inicial ampliado"),
          "editing the H1 keeps the caret in place",
        );
        await page.keyboard.type("!");
        await page.waitForFunction(
          () => document.querySelector(".doc-editor-content h1")?.textContent === "Titulo inicial ampliado!",
          null,
          { timeout: 5_000 },
        );
        await page.waitForFunction(
          () =>
            (document.querySelector('input[aria-label="Document title"]') as unknown as { value: string } | null)
              ?.value === "Titulo inicial ampliado!",
          null,
          { timeout: 5_000 },
        );
        await waitStoredTitle("Titulo inicial ampliado!");

        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector(".doc-editor-content", { timeout: 8_000 });
        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
            document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
          null,
          { timeout: 20_000 },
        );
        assert.equal(
          await page.locator(`.doc-editor-content [data-node-id="${titleId}"]`).textContent(),
          "Titulo inicial ampliado!",
          "H1 persists after reload",
        );
        assert.equal(
          await page.getByLabel("Document title").inputValue(),
          "Titulo inicial ampliado!",
          "title persists after reload",
        );

        await page.getByLabel("Document title").fill("Nombre superior");
        await page.keyboard.press("Enter");
        await page.waitForFunction(
          () => document.querySelector(".doc-editor-content h1")?.textContent === "Nombre superior",
          null,
          { timeout: 5_000 },
        );
        assert.equal(
          await page.getByLabel("Document title").inputValue(),
          "Nombre superior",
          "header keeps the new title",
        );
        await waitStoredTitle("Nombre superior");
        const afterRename = await page.evaluate(() => {
          const editor = document.querySelector(".doc-editor-content");
          return { editorFocused: document.activeElement === editor };
        });
        assert.equal(afterRename.editorFocused, true, "Enter in the title leaves focus in the editor after rename");
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "C1 combined two-session regression keeps writing, formatting, block order, undo and reload without duplicate title writes on remote H1",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "C1 Joint Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "C1 Joint Editor" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const editorCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, editorAccount);
      const titleId = nodeIdOf(901);
      const paragraphA = nodeIdOf(902);
      const paragraphB = nodeIdOf(903);
      const movedId = nodeIdOf(904);
      const lastId = nodeIdOf(905);
      const orderState = okState(
        rawState([
          heading(titleId, "Titulo conjunto", 1, { titleLink: true }),
          paragraph(paragraphA, "A: "),
          paragraph(paragraphB, "B: "),
          paragraph(movedId, "Mover"),
          paragraph(lastId, "Ultimo"),
        ]),
      );
      const artifactId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state: orderState,
        title: "Titulo conjunto",
      });
      const storedTitle = async (): Promise<string> => {
        const rows = await database.pool.query<{ title: string }>(`select title from artifacts where id = $1`, [
          artifactId,
        ]);
        return rows.rows[0]?.title ?? "";
      };
      const waitStoredTitle = async (expected: string): Promise<void> => {
        const deadline = Date.now() + 8_000;
        let current = await storedTitle();
        while (current !== expected && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          current = await storedTitle();
        }
        assert.equal(current, expected, `stored artifact title becomes "${expected}"`);
      };
      const oa = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      const ob = await openEditor({ browser, origin: uiUrl, artifactId, cookie: editorCookie });
      const titlePatches: { page: string; body: string }[] = [];
      const watchTitlePatches = (page: Page, label: string): void => {
        page.on("request", (request) => {
          if (request.method() === "PATCH" && request.url().includes(`/api/artifacts/${artifactId}/metadata`)) {
            titlePatches.push({ page: label, body: request.postData() ?? "" });
          }
        });
      };
      watchTitlePatches(oa.page, "a");
      watchTitlePatches(ob.page, "b");
      await watchConflicts(oa.page);
      await watchConflicts(ob.page);
      const initialOrder = [titleId, paragraphA, paragraphB, movedId, lastId];
      const movedOrder = [titleId, paragraphA, movedId, paragraphB, lastId];

      await placeCaretAtEnd(oa.page, paragraphA);
      await placeCaretAtEnd(ob.page, paragraphB);
      const expectedA: string[] = [];
      const expectedB: string[] = [];
      for (let round = 1; round <= 3; round += 1) {
        const tokenA = `a${round}; `;
        const tokenB = `b${round}; `;
        expectedA.push(tokenA);
        expectedB.push(tokenB);
        await Promise.all([typeBurst(oa.page, tokenA, 60, 120), typeBurst(ob.page, tokenB, 60, 120)]);
      }
      const textA = `A: ${expectedA.join("")}`;
      const textB = `B: ${expectedB.join("")}`;
      await waitParagraphs(oa.page, [textA, textB], 20_000);
      await waitParagraphs(ob.page, [textA, textB], 20_000);
      assert.equal(await conflictSeen(oa.page), 0, "session A had no spurious conflict while writing");
      assert.equal(await conflictSeen(ob.page), 0, "session B had no spurious conflict while writing");
      await waitSaved(oa.page, 20_000);
      await waitSaved(ob.page, 20_000);

      await moveBlockUp(oa.page, movedId);
      await waitBlockOrder(oa.page, movedOrder, 20_000);
      await waitBlockOrder(ob.page, movedOrder, 20_000);
      await placeCaretAtEnd(ob.page, lastId);
      await ob.page.keyboard.type("!");
      await waitParagraphs(oa.page, ["Ultimo!"], 20_000);
      await waitParagraphs(ob.page, ["Ultimo!"], 20_000);
      await waitBlockOrder(oa.page, movedOrder, 20_000);
      await waitBlockOrder(ob.page, movedOrder, 20_000);
      await waitSaved(oa.page, 20_000);
      await waitSaved(ob.page, 20_000);
      const afterMoveAndType = await draftState(database, artifactId);
      assert.deepEqual(
        afterMoveAndType.state.doc.content.map((node) => node.attrs.nodeId),
        movedOrder,
        "typing after a remote move keeps the moved order",
      );

      await oa.page.getByRole("button", { name: "Undo", exact: true }).click();
      await waitBlockOrder(oa.page, initialOrder, 20_000);
      await waitBlockOrder(ob.page, initialOrder, 20_000);
      await waitParagraphs(oa.page, [textA, textB, "Ultimo!"], 20_000);
      await waitParagraphs(ob.page, [textA, textB, "Ultimo!"], 20_000);
      await waitSaved(oa.page, 20_000);
      await waitSaved(ob.page, 20_000);
      const afterUndo = await draftState(database, artifactId);
      assert.deepEqual(
        afterUndo.state.doc.content.map((node) => node.attrs.nodeId),
        initialOrder,
        "undo restores the original order and keeps later text",
      );

      await placeCaretAtEnd(ob.page, paragraphA);
      await ob.page.getByRole("button", { name: "Bold" }).click();
      await ob.page.keyboard.type("negrita");
      await ob.page.getByRole("button", { name: "Bold" }).click();
      await ob.page.keyboard.type(" normal");
      const formattedA = `${textA}negrita normal`;
      await waitParagraphs(oa.page, [formattedA], 20_000);
      await waitParagraphs(ob.page, [formattedA], 20_000);
      await waitForBoldText(oa.page, paragraphA, "negrita");
      await waitForBoldText(ob.page, paragraphA, "negrita");
      await waitSaved(oa.page, 20_000);
      await waitSaved(ob.page, 20_000);

      assert.equal(
        titlePatches.length,
        0,
        `typing, moving and formatting do not write artifact metadata: ${JSON.stringify(titlePatches)}`,
      );
      await placeCaretAtEnd(oa.page, titleId);
      await oa.page.keyboard.type(" A");
      await waitHeadingText(oa.page, titleId, "Titulo conjunto A");
      await waitHeadingText(ob.page, titleId, "Titulo conjunto A");
      await waitStoredTitle("Titulo conjunto A");
      await oa.page.waitForTimeout(900);
      assert.equal(
        titlePatches.filter((patch) => patch.page === "a").length,
        1,
        `editing the H1 renames once: ${JSON.stringify(titlePatches)}`,
      );
      assert.equal(
        titlePatches.filter((patch) => patch.page === "b").length,
        0,
        `the remote H1 change does not trigger a title write: ${JSON.stringify(titlePatches)}`,
      );
      assert.equal(await oa.page.getByLabel("Document title").inputValue(), "Titulo conjunto A");

      await oa.page.getByLabel("Document title").fill("Nombre final");
      await oa.page.keyboard.press("Enter");
      await waitHeadingText(oa.page, titleId, "Nombre final");
      await waitHeadingText(ob.page, titleId, "Nombre final");
      await waitStoredTitle("Nombre final");
      await oa.page.waitForTimeout(900);
      assert.equal(
        titlePatches.filter((patch) => patch.page === "a").length,
        2,
        `renaming from the header writes once: ${JSON.stringify(titlePatches)}`,
      );
      assert.equal(
        titlePatches.filter((patch) => patch.page === "b").length,
        0,
        `the remote title and H1 change do not trigger a second session write: ${JSON.stringify(titlePatches)}`,
      );
      assert.equal(
        titlePatches[1]?.body.includes("Nombre final"),
        true,
        `the second write carries the new title: ${JSON.stringify(titlePatches)}`,
      );

      await oa.page.reload({ waitUntil: "domcontentloaded" });
      await ob.page.reload({ waitUntil: "domcontentloaded" });
      await oa.page.waitForSelector(".doc-editor-content");
      await ob.page.waitForSelector(".doc-editor-content");
      await waitBlockOrder(oa.page, initialOrder, 20_000);
      await waitBlockOrder(ob.page, initialOrder, 20_000);
      await waitHeadingText(oa.page, titleId, "Nombre final");
      await waitHeadingText(ob.page, titleId, "Nombre final");
      await waitParagraphs(oa.page, [formattedA, textB, "Ultimo!"], 20_000);
      await waitParagraphs(ob.page, [formattedA, textB, "Ultimo!"], 20_000);
      await waitForBoldText(oa.page, paragraphA, "negrita");
      await waitForBoldText(ob.page, paragraphA, "negrita");
      assert.equal(await oa.page.getByLabel("Document title").inputValue(), "Nombre final");
      assert.equal(await ob.page.getByLabel("Document title").inputValue(), "Nombre final");
      assert.equal(titlePatches.filter((patch) => patch.page === "b").length, 0);
      const finalStored = await draftState(database, artifactId);
      assert.deepEqual(
        finalStored.state.doc.content.map((node) => node.attrs.nodeId),
        initialOrder,
        "reload keeps block order",
      );
      const finalText = JSON.stringify(finalStored.state);
      assert.equal(finalText.includes("negrita"), true);
      assert.equal(finalText.includes('"type":"bold"'), true);
      assert.deepEqual(paragraphTexts(finalStored.state), [formattedA, textB, "Mover", "Ultimo!"]);
      await oa.context.close();
      await ob.context.close();
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "C1 title contract keeps rename to the owner, lets editor H1 stay independent, shows authorized renames in remote headers and surfaces errors without writes",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "C1 Title Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "C1 Title Editor" });
      const readerAccount = await seedTrustedAccount(database, { name: "C1 Title Reader" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const editorCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, editorAccount);
      const readerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, readerAccount);
      const titleId = nodeIdOf(1101);
      const bodyId = nodeIdOf(1102);
      const initialState = okState(
        rawState([heading(titleId, "Titulo inicial", 1, { titleLink: true }), paragraph(bodyId, "Cuerpo")]),
      );
      const artifactId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        readerId: readerAccount.userId,
        state: initialState,
        title: "Titulo inicial",
      });
      const storedTitle = async (): Promise<string> => {
        const rows = await database.pool.query<{ title: string }>(`select title from artifacts where id = $1`, [
          artifactId,
        ]);
        return rows.rows[0]?.title ?? "";
      };
      const waitStoredTitle = async (expected: string): Promise<void> => {
        const deadline = Date.now() + 8_000;
        let current = await storedTitle();
        while (current !== expected && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          current = await storedTitle();
        }
        assert.equal(current, expected, `stored artifact title becomes "${expected}"`);
      };
      const titleWrites: { page: string; body: string }[] = [];
      const watchTitleWrites = (page: Page, label: string): void => {
        page.on("request", (request) => {
          if (request.method() === "PATCH" && request.url().includes(`/api/artifacts/${artifactId}/metadata`)) {
            titleWrites.push({ page: label, body: request.postData() ?? "" });
          }
        });
      };
      const oa = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      const ob = await openEditor({ browser, origin: uiUrl, artifactId, cookie: editorCookie });
      const or = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: readerCookie,
        readOnly: true,
      });
      watchTitleWrites(oa.page, "owner");
      watchTitleWrites(ob.page, "editor");
      watchTitleWrites(or.page, "reader");
      const writesOf = (label: string): number => titleWrites.filter((entry) => entry.page === label).length;

      assert.equal(await readHeaderTitle(or.page), "Titulo inicial");
      assert.equal(await or.page.getByLabel("Document title").count(), 0, "reader has no title input");
      const readerState = await or.page.evaluate(() => {
        const content = document.querySelector(".doc-editor-content");
        return {
          ariaReadOnly: content?.getAttribute("aria-readonly") ?? null,
          editable: content?.getAttribute("contenteditable") ?? null,
        };
      });
      assert.equal(readerState.ariaReadOnly, "true", "reader content is exposed as read-only");
      assert.notEqual(readerState.editable, "true", "reader content is not editable");
      assert.equal(await ob.page.getByLabel("Document title").isEditable(), false, "editor cannot edit the name");
      assert.equal(await oa.page.getByLabel("Document title").isEditable(), true, "owner edits the name");

      await placeCaretAtEnd(ob.page, bodyId);
      await oa.page.getByLabel("Document title").fill("Nombre autorizado");
      await oa.page.keyboard.press("Enter");
      await waitHeaderTitle(oa.page, "Nombre autorizado");
      await waitHeaderTitle(ob.page, "Nombre autorizado");
      await waitHeaderTitle(or.page, "Nombre autorizado");
      await waitHeadingText(oa.page, titleId, "Nombre autorizado");
      await waitHeadingText(ob.page, titleId, "Nombre autorizado");
      await waitStoredTitle("Nombre autorizado");
      assert.equal(writesOf("owner"), 1, `one authorized owner write: ${JSON.stringify(titleWrites)}`);
      assert.equal(writesOf("editor"), 0);
      assert.equal(writesOf("reader"), 0);
      const editorFocused = await ob.page.evaluate(
        () => document.activeElement === document.querySelector(".doc-editor-content"),
      );
      assert.equal(editorFocused, true, "remote title update keeps the editor focused");
      await ob.page.keyboard.type(" sigue");
      await waitParagraphs(oa.page, ["Cuerpo sigue"], 20_000);
      await waitParagraphs(ob.page, ["Cuerpo sigue"], 20_000);
      await waitSaved(oa.page, 20_000);
      await waitSaved(ob.page, 20_000);

      await placeCaretAtEnd(oa.page, titleId);
      await oa.page.keyboard.type(" H1");
      await waitHeadingText(oa.page, titleId, "Nombre autorizado H1");
      await waitHeadingText(ob.page, titleId, "Nombre autorizado H1");
      await waitStoredTitle("Nombre autorizado H1");
      await waitHeaderTitle(ob.page, "Nombre autorizado H1");
      await waitHeaderTitle(or.page, "Nombre autorizado H1");
      await oa.page.waitForTimeout(900);
      assert.equal(writesOf("owner"), 2, `authorized H1 link renames once: ${JSON.stringify(titleWrites)}`);
      assert.equal(writesOf("editor"), 0, "remote H1 rename never writes from the editor session");
      assert.equal(writesOf("reader"), 0, "reader never writes metadata");

      await placeCaretAtEnd(ob.page, titleId);
      await ob.page.keyboard.type(" editado");
      await waitHeadingText(oa.page, titleId, "Nombre autorizado H1 editado");
      await waitHeadingText(ob.page, titleId, "Nombre autorizado H1 editado");
      await ob.page.waitForTimeout(1_000);
      assert.equal(await storedTitle(), "Nombre autorizado H1", "collaborator H1 edit does not rename the artifact");
      assert.equal(await readHeaderTitle(oa.page), "Nombre autorizado H1");
      assert.equal(await readHeaderTitle(ob.page), "Nombre autorizado H1");
      assert.equal(await readHeaderTitle(or.page), "Nombre autorizado H1");
      assert.equal(writesOf("owner"), 2, `editor H1 edit sends no metadata write: ${JSON.stringify(titleWrites)}`);
      assert.equal(writesOf("editor"), 0, `editor H1 edit sends no forbidden PATCH: ${JSON.stringify(titleWrites)}`);
      assert.equal(await ob.page.locator(".doc-notice").count(), 0, "editor H1 edit shows no rename error");
      await waitSaved(oa.page, 20_000);
      await waitSaved(ob.page, 20_000);

      await placeCaretAtEnd(oa.page, titleId);
      await oa.page.keyboard.type("!");
      await waitHeadingText(oa.page, titleId, "Nombre autorizado H1 editado!");
      await waitHeadingText(ob.page, titleId, "Nombre autorizado H1 editado!");
      await oa.page.waitForTimeout(900);
      assert.equal(await storedTitle(), "Nombre autorizado H1", "independent heading does not rename the artifact");
      assert.equal(await readHeaderTitle(oa.page), "Nombre autorizado H1");
      assert.equal(writesOf("owner"), 2, `independent heading edit sends no write: ${JSON.stringify(titleWrites)}`);

      await oa.page.getByLabel("Document title").fill("");
      await oa.page.keyboard.press("Enter");
      await oa.page.waitForFunction(
        () => (document.querySelector(".doc-notice")?.textContent ?? "").includes("Enter a title to save"),
        null,
        { timeout: 4_000 },
      );
      assert.equal(await readHeaderTitle(oa.page), "Nombre autorizado H1");
      assert.equal(writesOf("owner"), 2, "empty title never sends a PATCH");

      const tooLong = "x".repeat(201);
      await oa.page.getByLabel("Document title").fill(tooLong);
      await oa.page.keyboard.press("Enter");
      await oa.page.waitForFunction(
        () =>
          (document.querySelector(".doc-notice")?.textContent ?? "").includes("Titles are limited to 200 characters"),
        null,
        { timeout: 4_000 },
      );
      assert.equal(await readHeaderTitle(oa.page), "Nombre autorizado H1");
      assert.equal(writesOf("owner"), 2, "too long title never sends a PATCH");

      const metadataPattern = `**/api/artifacts/${artifactId}/metadata`;
      await oa.page.route(metadataPattern, async (route) => {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "rename_failed" }),
        });
      });
      await oa.page.getByLabel("Document title").fill("Nombre caido");
      await oa.page.keyboard.press("Enter");
      await oa.page.waitForFunction(
        () =>
          (document.querySelector(".doc-notice")?.textContent ?? "").includes(
            "The name could not be saved. Press Enter to try again.",
          ),
        null,
        { timeout: 4_000 },
      );
      assert.equal(await readHeaderTitle(oa.page), "Nombre autorizado H1");
      assert.equal(await storedTitle(), "Nombre autorizado H1");
      assert.equal(await readHeaderTitle(ob.page), "Nombre autorizado H1");
      assert.equal(await readHeaderTitle(or.page), "Nombre autorizado H1");
      assert.equal(writesOf("owner"), 3, "failed rename attempted once and did not repeat");
      assert.equal(writesOf("editor"), 0);
      assert.equal(writesOf("reader"), 0);
      await oa.page.unroute(metadataPattern);

      await oa.page.getByLabel("Document title").fill("Nombre final");
      await oa.page.keyboard.press("Enter");
      await waitHeaderTitle(oa.page, "Nombre final");
      await waitHeaderTitle(ob.page, "Nombre final");
      await waitHeaderTitle(or.page, "Nombre final");
      await waitStoredTitle("Nombre final");
      await oa.page.waitForTimeout(900);
      assert.equal(writesOf("owner"), 4, `retry after error writes once: ${JSON.stringify(titleWrites)}`);
      assert.equal(writesOf("editor"), 0);
      assert.equal(writesOf("reader"), 0);
      await oa.page.waitForFunction(
        () => (document.querySelector(".doc-notice")?.textContent ?? "").includes("independent"),
        null,
        { timeout: 4_000 },
      );
      const noticeLocator = oa.page.locator(".doc-notice");
      assert.equal(await noticeLocator.getAttribute("role"), "status", "independent heading hint is a status");
      assert.equal(
        await noticeLocator.getAttribute("aria-live"),
        "polite",
        "independent heading hint is a polite live region",
      );
      await waitHeadingText(oa.page, titleId, "Nombre autorizado H1 editado!");
      await waitHeadingText(ob.page, titleId, "Nombre autorizado H1 editado!");

      await oa.page.reload({ waitUntil: "domcontentloaded" });
      await ob.page.reload({ waitUntil: "domcontentloaded" });
      await or.page.reload({ waitUntil: "domcontentloaded" });
      await oa.page.waitForSelector(".doc-editor-content");
      await ob.page.waitForSelector(".doc-editor-content");
      await or.page.waitForSelector(".doc-editor-content");
      await waitHeaderTitle(oa.page, "Nombre final", 20_000);
      await waitHeaderTitle(ob.page, "Nombre final", 20_000);
      await waitHeaderTitle(or.page, "Nombre final", 20_000);
      await waitHeadingText(oa.page, titleId, "Nombre autorizado H1 editado!");
      await waitHeadingText(ob.page, titleId, "Nombre autorizado H1 editado!");
      await waitHeadingText(or.page, titleId, "Nombre autorizado H1 editado!");
      await waitParagraphs(oa.page, ["Cuerpo sigue"], 20_000);
      await waitParagraphs(ob.page, ["Cuerpo sigue"], 20_000);
      await waitParagraphs(or.page, ["Cuerpo sigue"], 20_000);
      assert.equal(await ob.page.getByLabel("Document title").isEditable(), false, "editor name stays read-only");
      assert.equal(await readHeaderTitle(or.page), "Nombre final");
      assert.equal(await storedTitle(), "Nombre final");
      assert.equal(writesOf("owner"), 4);
      assert.equal(writesOf("editor"), 0);
      assert.equal(writesOf("reader"), 0);
      await oa.context.close();
      await ob.context.close();
      await or.context.close();
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "C1b touch + button stays visible on the active block and inserts directly without hover or mouse",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "C1b Plus Touch Owner" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const viewports = [
        { name: "320x568", width: 320, height: 568 },
        { name: "390x844", width: 390, height: 844 },
        { name: "844x390", width: 844, height: 390 },
      ];
      const labels = ["Uno", "Dos", "Tres", "Cuatro"];
      for (const viewport of viewports) {
        const ids = labels.map((_, index) => nodeIdOf(900 + index));
        const state = okState(rawState(labels.map((label, index) => paragraph(ids[index]!, label))));
        const artifactId = await seedArtifact(database.pool, {
          ownerId: ownerAccount.userId,
          editorId: ownerAccount.userId,
          state,
          title: `C1b plus touch ${viewport.name}`,
        });
        const { context, page } = await openEditor({
          browser,
          origin: uiUrl,
          artifactId,
          cookie: ownerCookie,
          viewport: { width: viewport.width, height: viewport.height },
          touch: true,
        });
        try {
          const tapBox = async (box: { x: number; y: number; width: number; height: number }): Promise<void> => {
            await page.touchscreen.tap(Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2));
          };
          const tapBlock = async (nodeId: string): Promise<void> => {
            const block = page.locator(`.doc-editor-content [data-node-id="${nodeId}"]`);
            const box = await block.boundingBox();
            assert.ok(box, `${viewport.name}: block ${nodeId} has a box`);
            await page.touchscreen.tap(
              Math.round(box.x + Math.min(12, box.width / 2)),
              Math.round(box.y + box.height / 2),
            );
            await page.waitForFunction(
              (id) => {
                const target = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
                const gutter = document.querySelector(".doc-gutter");
                const plus = document.querySelector(".doc-gutter-insert button");
                if (target === null || gutter === null || plus === null) return false;
                const plusRect = plus.getBoundingClientRect();
                const anchor = window.getSelection()?.anchorNode ?? null;
                const anchorElement = anchor instanceof Element ? anchor : (anchor?.parentElement ?? null);
                const selectedId = anchorElement?.closest("[data-node-id]")?.getAttribute("data-node-id") ?? null;
                if (window.getComputedStyle(gutter).position === "fixed") {
                  return plusRect.width > 0 && selectedId === id;
                }
                const blockRect = target.getBoundingClientRect();
                return plusRect.width > 0 && selectedId === id && Math.abs(plusRect.top - blockRect.top) < 24;
              },
              nodeId,
              { timeout: 5_000 },
            );
          };
          const plusMetrics = () =>
            page.evaluate(() => {
              const plus = document.querySelector(".doc-gutter-insert button");
              const firstButton = document.querySelector(".doc-gutter-button");
              const block = document.querySelector(".doc-editor-content > *");
              if (plus === null || block === null) return null;
              const rect = plus.getBoundingClientRect();
              const blockRect = block.getBoundingClientRect();
              const style = window.getComputedStyle(plus);
              const buttons = Array.from(document.querySelectorAll(".doc-gutter-button"));
              const gutter = document.querySelector(".doc-gutter");
              const gutterRight = Math.max(...buttons.map((button) => button.getBoundingClientRect().right));
              const scrollerRect = document.querySelector(".doc-editor-scroller")?.getBoundingClientRect();
              const blockRects = Array.from(document.querySelectorAll(".doc-editor-content > *"))
                .map((node) => {
                  const b = node.getBoundingClientRect();
                  if (scrollerRect === undefined) return b;
                  const top = Math.max(b.top, scrollerRect.top);
                  const bottom = Math.min(b.bottom, scrollerRect.bottom);
                  const left = Math.max(b.left, scrollerRect.left);
                  const right = Math.min(b.right, scrollerRect.right);
                  return bottom <= top || right <= left ? null : { top, bottom, left, right };
                })
                .filter((rect) => rect !== null);
              const overlapsText = buttons.some((button) => {
                const r = button.getBoundingClientRect();
                return blockRects.some(
                  (b) => !(r.right <= b.left || r.left >= b.right || r.bottom <= b.top || r.top >= b.bottom),
                );
              });
              return {
                gutterPosition: gutter === null ? null : window.getComputedStyle(gutter).position,
                overlapsText,
                display: style.display,
                visibility: style.visibility,
                opacity: Number(style.opacity),
                pointerEvents: style.pointerEvents,
                ariaLabel: plus.getAttribute("aria-label"),
                top: rect.top,
                bottom: rect.bottom,
                left: rect.left,
                right: rect.right,
                width: rect.width,
                height: rect.height,
                blockLeft: blockRect.left,
                gutterRight,
                vw: window.innerWidth,
                vh: window.innerHeight,
                hoverNone: window.matchMedia("(hover: none)").matches,
                maxTouchPoints: navigator.maxTouchPoints,
                firstButtonLabel: firstButton?.getAttribute("aria-label") ?? null,
              };
            });
          type TouchAudit = {
            mousePointerMoves: number;
            mousePointerDowns: number;
            mousePointerOvers: number;
            touchPointerDowns: number;
          };
          const auditEvents = await page.evaluate(() => {
            const host = globalThis as unknown as { __plusTouchAudit?: TouchAudit };
            const audit: TouchAudit = {
              mousePointerMoves: 0,
              mousePointerDowns: 0,
              mousePointerOvers: 0,
              touchPointerDowns: 0,
            };
            host.__plusTouchAudit = audit;
            document.addEventListener("pointermove", (event) => {
              if (event.pointerType === "mouse") audit.mousePointerMoves += 1;
            });
            document.addEventListener("pointerover", (event) => {
              if (event.pointerType === "mouse") audit.mousePointerOvers += 1;
            });
            document.addEventListener("pointerdown", (event) => {
              if (event.pointerType === "mouse") audit.mousePointerDowns += 1;
              if (event.pointerType === "touch") audit.touchPointerDowns += 1;
            });
            return audit;
          });
          assert.ok(auditEvents, `${viewport.name}: audit installed`);

          const initial = await plusMetrics();
          assert.ok(initial, `${viewport.name}: initial + button exists`);
          assert.equal(initial!.hoverNone, true, `${viewport.name}: emulated context has no hover`);
          assert.ok(initial!.maxTouchPoints > 0, `${viewport.name}: emulated context reports touch points`);
          assert.equal(
            initial!.ariaLabel,
            "Insert block below",
            `${viewport.name}: initial + is the insert-block button`,
          );
          assert.notEqual(initial!.display, "none", `${viewport.name}: + is rendered without hover`);
          assert.equal(initial!.visibility, "visible", `${viewport.name}: + is visible without hover`);
          assert.ok(initial!.opacity > 0.9, `${viewport.name}: + opacity is visible without hover`);
          assert.notEqual(initial!.pointerEvents, "none", `${viewport.name}: + accepts touch without hover`);
          assert.ok(
            initial!.width >= 24 && initial!.height >= 24,
            `${viewport.name}: + touch target is at least 24px (${initial!.width}x${initial!.height})`,
          );
          assert.ok(
            initial!.top >= -0.5 &&
              initial!.bottom <= viewport.height + 0.5 &&
              initial!.left >= -0.5 &&
              initial!.right <= viewport.width + 0.5,
            `${viewport.name}: initial + is inside the viewport`,
          );
          assert.equal(initial!.overlapsText, false, `${viewport.name}: + and gutter do not overlap block text`);
          if (initial!.gutterPosition !== "fixed") {
            assert.ok(
              initial!.gutterRight <= initial!.blockLeft + 0.5,
              `${viewport.name}: side gutter stays left of the text (${initial!.gutterRight} <= ${initial!.blockLeft})`,
            );
          }

          await tapBlock(ids[0]!);
          const firstActive = await plusMetrics();
          assert.ok(firstActive, `${viewport.name}: + exists on the first active block`);
          assert.notEqual(firstActive!.display, "none", `${viewport.name}: + visible after tapping the first block`);
          const firstPlusBox = await page.getByRole("button", { name: "Insert block below" }).boundingBox();
          assert.ok(firstPlusBox, `${viewport.name}: first + has a touch box`);
          await tapBox(firstPlusBox!);
          const plusMenu = page.getByRole("menu", { name: "Insert block below" });
          await plusMenu.waitFor({ state: "visible", timeout: 5_000 });
          const headingItem = plusMenu.getByRole("menuitem", { name: "Heading 2" });
          await headingItem.scrollIntoViewIfNeeded();
          const headingItemBox = await headingItem.boundingBox();
          assert.ok(headingItemBox, `${viewport.name}: + menu item has a touch box`);
          await tapBox(headingItemBox!);
          await page.waitForFunction(() => document.querySelector(".doc-editor-content h2") !== null, null, {
            timeout: 5_000,
          });
          await page.keyboard.type("Nuevo primero");
          await page.waitForFunction(
            () => document.querySelector(".doc-editor-content h2")?.textContent === "Nuevo primero",
            null,
            { timeout: 5_000 },
          );
          const afterFirstInsert = await page.evaluate(() =>
            Array.from(document.querySelectorAll(".doc-editor-content > *")).map(
              (node) => `${node.getAttribute("data-node-id") ?? node.tagName}:${node.textContent ?? ""}`,
            ),
          );
          assert.equal(
            afterFirstInsert[afterFirstInsert.length > 1 ? 1 : 0]?.endsWith(":Nuevo primero"),
            true,
            `${viewport.name}: tapping + on the first active block inserts after it (${JSON.stringify(afterFirstInsert)})`,
          );

          await tapBlock(ids[1]!);
          const secondActive = await plusMetrics();
          assert.ok(secondActive, `${viewport.name}: + exists on the tapped active block`);
          assert.notEqual(secondActive!.display, "none", `${viewport.name}: + remains visible on active block`);
          assert.equal(secondActive!.visibility, "visible", `${viewport.name}: + visibility on active block`);
          assert.ok(
            secondActive!.width >= 24 && secondActive!.height >= 24,
            `${viewport.name}: + keeps its touch target`,
          );
          assert.equal(secondActive!.overlapsText, false, `${viewport.name}: + does not overlap the active block text`);
          if (secondActive!.gutterPosition !== "fixed") {
            assert.ok(
              secondActive!.gutterRight <= secondActive!.blockLeft + 0.5,
              `${viewport.name}: side gutter stays left of the active block text`,
            );
          }
          const secondPlusBox = await page.getByRole("button", { name: "Insert block below" }).boundingBox();
          assert.ok(secondPlusBox, `${viewport.name}: second + has a touch box`);
          await tapBox(secondPlusBox!);
          await plusMenu.waitFor({ state: "visible", timeout: 5_000 });
          const quoteItem = plusMenu.getByRole("menuitem", { name: "Quote" });
          await quoteItem.scrollIntoViewIfNeeded();
          const quoteItemBox = await quoteItem.boundingBox();
          assert.ok(quoteItemBox, `${viewport.name}: second + menu item has a touch box`);
          await tapBox(quoteItemBox!);
          await page.waitForFunction(() => document.querySelector(".doc-editor-content blockquote") !== null, null, {
            timeout: 5_000,
          });
          await page.keyboard.type("Cita tactil");
          await page.waitForFunction(
            () => document.querySelector(".doc-editor-content blockquote")?.textContent === "Cita tactil",
            null,
            { timeout: 5_000 },
          );
          const afterSecondInsert = await page.evaluate(() =>
            Array.from(document.querySelectorAll(".doc-editor-content > *")).map(
              (node) =>
                `${node.getAttribute("data-node-id") ?? node.tagName}:${node.tagName}:${node.textContent ?? ""}`,
            ),
          );
          const segundoIndex = afterSecondInsert.findIndex((entry) => entry.startsWith(`${ids[1]}:`));
          assert.ok(segundoIndex >= 0, `${viewport.name}: source block remains after direct + insert`);
          assert.equal(
            afterSecondInsert[segundoIndex + 1]?.endsWith(":BLOCKQUOTE:Cita tactil"),
            true,
            `${viewport.name}: tapping + on the active block inserts and writes there (${JSON.stringify(afterSecondInsert)})`,
          );
          const focusedAfterInsert = await page.evaluate(() => {
            const editor = document.querySelector(".doc-editor-content");
            const selection = window.getSelection();
            return {
              editorFocused: document.activeElement === editor,
              selectionText: selection?.anchorNode?.textContent ?? null,
            };
          });
          assert.equal(
            focusedAfterInsert.editorFocused,
            true,
            `${viewport.name}: focus stays in the editor after + insert`,
          );
          assert.ok(
            (focusedAfterInsert.selectionText ?? "").includes("Cita tactil"),
            `${viewport.name}: caret stays in the inserted block`,
          );
          const finalPlus = await plusMetrics();
          assert.ok(finalPlus && finalPlus.display !== "none", `${viewport.name}: + is visible again after insert`);
          const audit = await page.evaluate(() => {
            const host = globalThis as unknown as { __plusTouchAudit?: TouchAudit };
            return host.__plusTouchAudit ?? null;
          });
          assert.ok(audit, `${viewport.name}: audit readable`);
          assert.equal(
            audit!.mousePointerMoves,
            0,
            `${viewport.name}: no mouse pointer movement was used (${JSON.stringify(audit)})`,
          );
          assert.equal(audit!.mousePointerDowns, 0, `${viewport.name}: no mouse pointer press was used`);
          assert.equal(audit!.mousePointerOvers, 0, `${viewport.name}: no mouse pointer hover was used`);
          assert.ok(
            audit!.touchPointerDowns >= 6,
            `${viewport.name}: interactions came from touch (${audit!.touchPointerDowns})`,
          );
          console.log(
            `[touch-plus] ${viewport.name} ${JSON.stringify({
              hoverNone: initial!.hoverNone,
              maxTouchPoints: initial!.maxTouchPoints,
              plus: { display: initial!.display, width: initial!.width, height: initial!.height },
              gutterRight: initial!.gutterRight,
              blockLeft: initial!.blockLeft,
              afterFirstInsert,
              afterSecondInsert,
              audit,
            })}`,
          );
        } finally {
          await context.close();
        }
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

const readerScrollOf = (page: Page) =>
  page.evaluate(() => {
    const scroller = document.querySelector(".doc-editor-scroller");
    return {
      scrollTop: scroller?.scrollTop ?? 0,
      scrollHeight: scroller?.scrollHeight ?? 0,
      clientHeight: scroller?.clientHeight ?? 0,
    };
  });

const setReaderScroll = (page: Page, top: number) =>
  page.evaluate((value) => {
    const scroller = document.querySelector(".doc-editor-scroller");
    if (scroller !== null) scroller.scrollTop = value;
    return scroller?.scrollTop ?? 0;
  }, top);

const selectReaderText = (page: Page, prefix: string, from: number, to: number) =>
  page.evaluate(
    ({ startsWith, start, end }) => {
      const block = Array.from(document.querySelectorAll(".doc-editor-content > *")).find((node) =>
        (node.textContent ?? "").startsWith(startsWith),
      );
      const textNode = block?.firstChild ?? null;
      if (textNode === null) throw new Error(`reader block ${startsWith} has no text node`);
      const range = document.createRange();
      range.setStart(textNode, start);
      range.setEnd(textNode, end);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return { text: selection?.toString() ?? "", anchorOffset: selection?.anchorOffset ?? 0 };
    },
    { startsWith: prefix, start: from, end: to },
  );

const readReaderSelection = (page: Page) =>
  page.evaluate(() => {
    const selection = window.getSelection();
    return {
      text: selection?.toString() ?? "",
      anchorText: selection?.anchorNode?.textContent ?? "",
      anchorOffset: selection?.anchorOffset ?? 0,
      focusOffset: selection?.focusOffset ?? 0,
      collapsed: selection?.isCollapsed ?? true,
    };
  });

const firstVisibleReaderBlock = (page: Page) =>
  page.evaluate(() => {
    const scroller = document.querySelector(".doc-editor-scroller");
    if (scroller === null) throw new Error("reader scroller is missing");
    const scrollerBox = scroller.getBoundingClientRect();
    const blocks = Array.from(document.querySelectorAll(".doc-editor-content > [data-node-id]"));
    const first = blocks.find((block) => {
      const rect = block.getBoundingClientRect();
      return rect.bottom > scrollerBox.top + 0.5 && rect.top < scrollerBox.bottom - 0.5;
    });
    if (first === undefined) return null;
    const rect = first.getBoundingClientRect();
    return {
      id: first.getAttribute("data-node-id") ?? "",
      text: (first.textContent ?? "").slice(0, 48),
      offset: rect.top - scrollerBox.top,
      scrollTop: scroller.scrollTop,
    };
  });

const readerBlockOffset = (page: Page, nodeId: string) =>
  page.evaluate((id) => {
    const scroller = document.querySelector(".doc-editor-scroller");
    const block = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
    if (scroller === null || block === null) return null;
    return block.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  }, nodeId);

const scrollReaderBlockToTop = async (page: Page, nodeId: string): Promise<void> => {
  await page.evaluate((id) => {
    const scroller = document.querySelector(".doc-editor-scroller");
    const block = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
    if (scroller === null || block === null) throw new Error(`reader block ${id} is missing`);
    const scrollerTop = scroller.getBoundingClientRect().top;
    const blockTop = block.getBoundingClientRect().top;
    scroller.scrollTop += blockTop - scrollerTop;
  }, nodeId);
  await page.waitForTimeout(80);
};

const selectReaderBlockText = (page: Page, nodeId: string, from: number, to: number) =>
  page.evaluate(
    ({ id, start, end }) => {
      const block = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
      const textNode = block?.firstChild ?? null;
      if (textNode === null) throw new Error(`reader block ${id} has no text node`);
      const range = document.createRange();
      range.setStart(textNode, start);
      range.setEnd(textNode, end);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return { text: selection?.toString() ?? "", anchorOffset: selection?.anchorOffset ?? 0 };
    },
    { id: nodeId, start: from, end: to },
  );

const setReaderPageHidden = (page: Page, hidden: boolean) =>
  page.evaluate((value) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (value ? "hidden" : "visible"),
    });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
    const event = new (globalThis as unknown as { Event: new (type: string) => unknown }).Event("visibilitychange");
    window.dispatchEvent(event);
    return document.visibilityState;
  }, hidden);

const readerTextIncludes = (page: Page, text: string, timeout = 15_000) =>
  page.waitForFunction(
    (marker) => (document.querySelector(".doc-editor-content")?.textContent ?? "").includes(marker),
    text,
    { timeout },
  );

const waitReaderBlockGone = (page: Page, nodeId: string, timeout = 15_000) =>
  page.waitForFunction((id) => document.querySelector(`.doc-editor-content [data-node-id="${id}"]`) === null, nodeId, {
    timeout,
  });

test(
  "D2 authorized reader refreshes projected content without reload through human edits and MCP delivery, keeps scroll and selection, reconnects and stops on revocation",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "D2 Live Owner" });
      const readerAccount = await seedTrustedAccount(database, { name: "D2 Live Reader" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const readerCookie = await signInTrustedAccount(apiUrl, uiUrl, readerAccount);
      const mcpToken = await earnToken({
        baseUrl: apiUrl,
        origin: uiUrl,
        cookie: ownerCookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: uiUrl }),
      });
      const outline = [
        ...Array.from({ length: 18 }, (_, index) => ({ label: `Entrega ${index}` })),
        { label: "Reserva humana" },
        { label: "Entrega posterior" },
      ];
      const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
        title: "Lector vivo",
        kind: "doc",
        outline,
        idempotencyKey: `reader-live-start-${randomUUID()}`,
      });
      const artifactId = String(started.artifactId);
      const sessionId = String(started.sessionId);
      const reservations = started.reservations as { id: string; label: string }[];
      assert.equal(reservations.length, outline.length);
      const firstReservation = reservations[18]!.id;
      const secondReservation = reservations[19]!.id;
      const intent = await callMcp(apiUrl, mcpToken, "artifact_generation_update", {
        artifactId,
        idempotencyKey: `reader-live-intent-${randomUUID()}`,
        mutation: { kind: "intent", intent: { label: "NOTA-PRIVADA", reservationId: firstReservation } },
      });
      assert.equal(intent.error, undefined);
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'reader')`,
        [artifactId, readerAccount.userId, ownerAccount.userId],
      );
      const initialDelivery = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId,
        baseSeq: (await draftState(database, artifactId)).seq,
        idempotencyKey: `reader-live-initial-${randomUUID()}`,
        ops: reservations.slice(0, 18).map((entry, index) => ({
          op: "replace_markdown",
          node: { nodeId: entry.id },
          markdown: `Bloque ${index} ${"texto largo ".repeat(18)}\n`,
        })),
        generation: { sessionId },
      });
      assert.equal(initialDelivery.error, undefined, JSON.stringify(initialDelivery));
      assert.equal(initialDelivery.replayed, false);

      const reader = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: readerCookie,
        readOnly: true,
        viewport: { width: 1000, height: 600 },
      });
      const readerLoads: number[] = [];
      reader.page.on("load", () => readerLoads.push(Date.now()));
      const readerDocumentRequests: number[] = [];
      reader.page.on("request", (request) => {
        if (request.method() === "GET" && request.url().includes(`/api/artifacts/${artifactId}/document`)) {
          readerDocumentRequests.push(Date.now());
        }
      });
      await reader.page.waitForFunction(
        () => {
          const text = document.querySelector(".doc-editor-content")?.textContent ?? "";
          return text.includes("Lector vivo") && text.includes("Bloque 0") && text.includes("Bloque 17");
        },
        null,
        { timeout: 20_000 },
      );
      const initialReaderText = await reader.page.locator(".doc-editor-content").innerText();
      assert.equal(initialReaderText.includes("[!pending]"), false, "reader never sees pending markers");
      assert.equal(initialReaderText.includes("Reserva humana"), false, "reader never sees undelivered reservation");
      assert.equal(initialReaderText.includes("Entrega posterior"), false, "reader never sees pending reservation");
      assert.equal(initialReaderText.includes("NOTA-PRIVADA"), false, "reader never sees private agent notes");

      const beforeScroll = await readerScrollOf(reader.page);
      assert.ok(beforeScroll.scrollHeight > beforeScroll.clientHeight + 200, "reader content is scrollable");
      const scrollTop = await setReaderScroll(reader.page, 260);
      assert.ok(Math.abs(scrollTop - 260) <= 2, "reader scroll set before the update");
      await reader.page.waitForTimeout(100);
      const scrolled = await readerScrollOf(reader.page);
      assert.ok(Math.abs(scrolled.scrollTop - 260) <= 2, "reader scroll moved before the update");
      const selected = await selectReaderText(reader.page, "Bloque 8 ", 2, 9);
      assert.equal(selected.text.length, 7, "reader selected text before the update");
      const selectionBefore = await readReaderSelection(reader.page);
      const scrollBefore = await readerScrollOf(reader.page);

      const owner = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      await owner.page.waitForFunction(
        (id) => {
          const node = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
          const inner = node?.innerText ?? "";
          return (
            node?.getAttribute("data-reservation-state") === "pending" &&
            /Agent is (writing|working): Reserva humana/.test(inner) &&
            inner.includes("[!pending]") === false
          );
        },
        firstReservation,
        { timeout: 20_000 },
      );
      const humanNode = owner.page.locator(`.doc-editor-content [data-node-id="${firstReservation}"]`);
      await humanNode.click();
      await owner.page.keyboard.press("End");
      await owner.page.keyboard.type("Notas humanas");
      await waitSaved(owner.page, 20_000);
      await owner.page.waitForFunction(
        (id) => document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Notas humanas",
        firstReservation,
        { timeout: 20_000 },
      );
      await reader.page.waitForFunction(
        () => (document.querySelector(".doc-editor-content")?.textContent ?? "").includes("Notas humanas"),
        null,
        { timeout: 15_000 },
      );
      assert.equal(readerLoads.length, 0, "human write updated the reader without reloading");
      const afterHumanText = await reader.page.locator(".doc-editor-content").innerText();
      assert.equal(afterHumanText.includes("[!pending]"), false);
      assert.equal(afterHumanText.includes("Entrega posterior"), false);
      assert.equal(afterHumanText.includes("NOTA-PRIVADA"), false);
      const scrollAfterHuman = await readerScrollOf(reader.page);
      assert.ok(
        Math.abs(scrollAfterHuman.scrollTop - scrollBefore.scrollTop) <= 2,
        `human write kept reader scroll ${scrollBefore.scrollTop} -> ${scrollAfterHuman.scrollTop}`,
      );
      assert.deepEqual(await readReaderSelection(reader.page), selectionBefore, "human write kept reader selection");

      const delivery = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId,
        baseSeq: (await draftState(database, artifactId)).seq,
        idempotencyKey: `reader-live-delivery-${randomUUID()}`,
        ops: [
          {
            op: "replace_markdown",
            node: { nodeId: secondReservation },
            markdown: "Entrega posterior desde MCP.\n",
          },
        ],
        generation: { sessionId, close: true },
      });
      assert.equal(delivery.replayed, false);
      await reader.page.waitForFunction(
        () =>
          (document.querySelector(".doc-editor-content")?.textContent ?? "").includes("Entrega posterior desde MCP."),
        null,
        { timeout: 15_000 },
      );
      assert.equal(readerLoads.length, 0, "MCP delivery updated the reader without reloading");
      const afterDeliveryText = await reader.page.locator(".doc-editor-content").innerText();
      assert.equal(afterDeliveryText.includes("[!pending]"), false);
      assert.equal(afterDeliveryText.includes("NOTA-PRIVADA"), false);
      const scrollAfterDelivery = await readerScrollOf(reader.page);
      assert.ok(
        Math.abs(scrollAfterDelivery.scrollTop - scrollBefore.scrollTop) <= 2,
        `MCP delivery kept reader scroll ${scrollBefore.scrollTop} -> ${scrollAfterDelivery.scrollTop}`,
      );
      assert.deepEqual(await readReaderSelection(reader.page), selectionBefore, "MCP delivery kept reader selection");

      await reader.context.setOffline(true);
      await owner.page.keyboard.press("End");
      await owner.page.keyboard.type(" dos");
      await waitSaved(owner.page, 20_000);
      await owner.page.waitForFunction(
        (id) =>
          document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Notas humanas dos",
        firstReservation,
        { timeout: 20_000 },
      );
      await reader.page.waitForTimeout(1_600);
      const offlineText = await reader.page.locator(".doc-editor-content").innerText();
      assert.equal(offlineText.includes("Notas humanas dos"), false, "offline reader keeps the previous projection");
      assert.equal(offlineText.includes("Notas humanas"), true, "offline reader keeps readable content");
      await reader.context.setOffline(false);
      await reader.page.waitForFunction(
        () => (document.querySelector(".doc-editor-content")?.textContent ?? "").includes("Notas humanas dos"),
        null,
        { timeout: 15_000 },
      );
      assert.equal(readerLoads.length, 0, "reconnection refreshed the reader without reloading");
      assert.deepEqual(await readReaderSelection(reader.page), selectionBefore, "reconnection kept reader selection");

      await database.pool.query(`delete from "artifactShares" where "artifactId" = $1 and "sharedWithUserId" = $2`, [
        artifactId,
        readerAccount.userId,
      ]);
      await reader.page.waitForFunction(
        () => {
          const heading = document.querySelector("main h1")?.textContent ?? "";
          return /no longer have access|doesn.t exist|don.t have access/i.test(heading);
        },
        null,
        { timeout: 20_000 },
      );
      const requestsAtRevoke = readerDocumentRequests.length;
      await owner.page.keyboard.press("End");
      await owner.page.keyboard.type(" tres");
      await waitSaved(owner.page, 20_000);
      await owner.page.waitForFunction(
        (id) =>
          document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent ===
          "Notas humanas dos tres",
        firstReservation,
        { timeout: 20_000 },
      );
      await reader.page.waitForTimeout(1_800);
      assert.equal(
        readerDocumentRequests.length,
        requestsAtRevoke,
        "revoked reader stops polling the protected document",
      );
      const accessHidden = await reader.page.evaluate(() => {
        const wrapper = document.querySelector("[data-access-view]");
        return wrapper === null || wrapper.hasAttribute("hidden");
      });
      assert.equal(accessHidden, true, "revoked reader content is hidden behind the access screen");
      assert.equal(
        (await reader.page.locator("body").innerText()).includes("Notas humanas dos tres"),
        false,
        "revoked reader receives no further content",
      );
      await reader.context.close();
      await owner.context.close();
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

type LiveGenerationView = {
  status?: string;
  reservations?: { id: string; label?: string; state: string }[];
  currentIntent?: unknown;
};

async function waitLiveReservationState(
  apiUrl: string,
  cookie: string,
  artifactId: string,
  reservationId: string,
  expected: string,
  timeout = 25_000,
): Promise<LiveGenerationView> {
  const deadline = Date.now() + timeout;
  let last: unknown = null;
  while (Date.now() < deadline) {
    const response = await fetch(`${apiUrl}/api/artifacts/${artifactId}/generation/live?tab=main`, {
      headers: { cookie },
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 200) {
      const live = (await response.json()) as { generation?: LiveGenerationView };
      const row = live.generation?.reservations?.find((entry) => entry.id === reservationId);
      last = { status: live.generation?.status, state: row?.state };
      if (row?.state === expected) return live.generation ?? {};
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`reservation ${reservationId} never reached ${expected}: ${JSON.stringify(last)}`);
}

async function waitLiveGenerationStatus(
  apiUrl: string,
  cookie: string,
  artifactId: string,
  expected: string,
  timeout = 25_000,
): Promise<LiveGenerationView> {
  const deadline = Date.now() + timeout;
  let last: unknown = null;
  while (Date.now() < deadline) {
    const response = await fetch(`${apiUrl}/api/artifacts/${artifactId}/generation/live?tab=main`, {
      headers: { cookie },
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 200) {
      const live = (await response.json()) as { generation?: LiveGenerationView };
      last = live.generation?.status;
      if (live.generation?.status === expected) return live.generation;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`generation never reached ${expected}: ${JSON.stringify(last)}`);
}

function draftBlockTextOf(state: DocState, nodeId: string): string | null {
  const node = state.doc.content.find((entry) => (entry.attrs as { nodeId?: string } | undefined)?.nodeId === nodeId);
  if (node === undefined) return null;
  const loose = node as unknown as { attrs?: { source?: string }; content?: unknown[] };
  if (typeof loose.attrs?.source === "string") return loose.attrs.source;
  if (!Array.isArray(loose.content)) return "";
  return loose.content
    .map((child) => {
      const record = child as { type?: string; text?: string; content?: unknown[] };
      if (record.type === "text") return record.text ?? "";
      if (Array.isArray(record.content)) {
        return record.content
          .map((inner) => {
            const innerRecord = inner as { type?: string; text?: string };
            return innerRecord.type === "text" ? (innerRecord.text ?? "") : "";
          })
          .join("");
      }
      return "";
    })
    .join("");
}

async function waitDraftBlockText(
  database: Database,
  artifactId: string,
  nodeId: string,
  expected: string,
  timeout = 20_000,
): Promise<{ seq: number; state: DocState }> {
  const deadline = Date.now() + timeout;
  let last: unknown = null;
  while (Date.now() < deadline) {
    const row = await draftState(database, artifactId);
    const text = draftBlockTextOf(row.state, nodeId);
    last = text;
    if (text === expected) return row;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`draft block ${nodeId} never became ${JSON.stringify(expected)}: ${JSON.stringify(last)}`);
}

async function reservationBadgeCenter(page: Page, reservationId: string): Promise<{ x: number; y: number }> {
  const badge = page.locator(`.doc-editor-content [data-node-id="${reservationId}"] .doc-reservation-badge`);
  await badge.waitFor({ state: "visible", timeout: 20_000 });
  await badge.scrollIntoViewIfNeeded();
  const box = await badge.boundingBox();
  assert.ok(box !== null, `reservation ${reservationId} badge has a box`);
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

async function readerDocumentJson(
  apiUrl: string,
  cookie: string,
  artifactId: string,
): Promise<Record<string, unknown>> {
  const response = await fetch(`${apiUrl}/api/artifacts/${artifactId}/document`, {
    headers: { cookie },
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, 200);
  return (await response.json()) as Record<string, unknown>;
}

async function waitReservationPendingBadge(
  page: Page,
  reservationId: string,
  label: string,
  timeout = 20_000,
): Promise<void> {
  try {
    await page.waitForFunction(
      ({ id, text }) => {
        const node = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
        const inner = node?.innerText ?? "";
        return (
          node?.getAttribute("data-reservation-state") === "pending" &&
          node?.getAttribute("data-reservation-id") === id &&
          inner.includes(text) &&
          inner.includes("[!pending]") === false
        );
      },
      { id: reservationId, text: `Agent is working: ${label}` },
      { timeout },
    );
  } catch (error) {
    const state = await page.evaluate((id) => {
      const node = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
      return {
        editor: document.querySelector(".doc-editor-content")?.innerText ?? "",
        nodeState: node?.getAttribute("data-reservation-state") ?? null,
        nodeText: node?.innerText ?? null,
        save: document.querySelector('[data-testid="doc-save"]')?.textContent ?? null,
        active: document.activeElement?.getAttribute("class") ?? null,
      };
    }, reservationId);
    throw new Error(
      `reservation ${reservationId} pending badge not restored (${label}): ${JSON.stringify(state)} ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

test(
  "C1 independent H1 never relinks by matching title text across reload, remote edit and owner rename",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "H1 Link Independent Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "H1 Link Independent Editor" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const editorCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, editorAccount);
      const titleId = nodeIdOf(1201);
      const bodyId = nodeIdOf(1202);
      const state = okState(rawState([heading(titleId, "H1 independiente", 1), paragraph(bodyId, "Cuerpo")]));
      const artifactId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state,
        title: "Titulo del doc",
      });
      const storedTitle = async (): Promise<string> => {
        const rows = await database.pool.query<{ title: string }>(`select title from artifacts where id = $1`, [
          artifactId,
        ]);
        return rows.rows[0]?.title ?? "";
      };
      const titleWrites: { page: string; body: string }[] = [];
      const watchTitleWrites = (page: Page, label: string): void => {
        page.on("request", (request) => {
          if (request.method() === "PATCH" && request.url().includes(`/api/artifacts/${artifactId}/metadata`)) {
            titleWrites.push({ page: label, body: request.postData() ?? "" });
          }
        });
      };
      const replaceHeading = async (page: Page, text: string): Promise<void> => {
        const locator = page.locator(`.doc-editor-content [data-node-id="${titleId}"]`);
        await locator.click();
        await page.keyboard.press("End");
        await page.keyboard.press("Shift+Home");
        await page.keyboard.press("Backspace");
        if (text.length > 0) await page.keyboard.type(text);
      };
      const owner = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      const editor = await openEditor({ browser, origin: uiUrl, artifactId, cookie: editorCookie });
      watchTitleWrites(owner.page, "owner");
      watchTitleWrites(editor.page, "editor");
      const writesOf = (label: string): number => titleWrites.filter((entry) => entry.page === label).length;
      try {
        await placeCaretAtEnd(owner.page, titleId);
        await owner.page.keyboard.type(" extra");
        await waitHeadingText(owner.page, titleId, "H1 independiente extra");
        await waitHeadingText(editor.page, titleId, "H1 independiente extra");
        await owner.page.waitForTimeout(900);
        assert.equal(await storedTitle(), "Titulo del doc", "independent H1 edit does not rename the artifact");
        assert.equal(await readHeaderTitle(owner.page), "Titulo del doc");
        assert.equal(
          writesOf("owner"),
          0,
          `independent H1 edit sends no metadata write: ${JSON.stringify(titleWrites)}`,
        );

        await replaceHeading(editor.page, "Titulo del doc");
        await waitHeadingText(owner.page, titleId, "Titulo del doc");
        await waitHeadingText(editor.page, titleId, "Titulo del doc");
        await owner.page.waitForTimeout(900);
        assert.equal(await storedTitle(), "Titulo del doc");
        assert.equal(writesOf("owner"), 0, "remote H1 edit to the current title sends no metadata write");
        assert.equal(writesOf("editor"), 0, "editor H1 edit never writes metadata");

        await placeCaretAtEnd(owner.page, titleId);
        await owner.page.keyboard.type("!");
        await waitHeadingText(owner.page, titleId, "Titulo del doc!");
        await waitHeadingText(editor.page, titleId, "Titulo del doc!");
        await owner.page.waitForTimeout(900);
        assert.equal(await storedTitle(), "Titulo del doc", "remote match does not relink the independent H1");
        assert.equal(
          writesOf("owner"),
          0,
          `owner edit after remote match sends no metadata write: ${JSON.stringify(titleWrites)}`,
        );

        await replaceHeading(editor.page, "Titulo del doc");
        await waitHeadingText(owner.page, titleId, "Titulo del doc");
        await waitHeadingText(editor.page, titleId, "Titulo del doc");
        await waitSaved(owner.page, 20_000);
        await waitSaved(editor.page, 20_000);
        await owner.page.reload({ waitUntil: "domcontentloaded" });
        await owner.page.waitForSelector(".doc-editor-content");
        await waitHeadingText(owner.page, titleId, "Titulo del doc", 20_000);
        await owner.page.waitForFunction(
          () =>
            document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
            document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
          null,
          { timeout: 20_000 },
        );
        await placeCaretAtEnd(owner.page, titleId);
        await owner.page.keyboard.type(" tras recarga");
        await waitHeadingText(owner.page, titleId, "Titulo del doc tras recarga");
        await waitHeadingText(editor.page, titleId, "Titulo del doc tras recarga");
        await owner.page.waitForTimeout(900);
        assert.equal(await storedTitle(), "Titulo del doc", "reload never relinks an independent H1 by title text");
        assert.equal(
          writesOf("owner"),
          0,
          `reloaded independent H1 edit sends no metadata write: ${JSON.stringify(titleWrites)}`,
        );

        await owner.page.getByLabel("Document title").fill("Nombre superior");
        await owner.page.keyboard.press("Enter");
        await waitHeaderTitle(owner.page, "Nombre superior");
        await waitHeaderTitle(editor.page, "Nombre superior", 20_000);
        await waitHeadingText(owner.page, titleId, "Titulo del doc tras recarga");
        await waitHeadingText(editor.page, titleId, "Titulo del doc tras recarga");
        await owner.page.waitForFunction(
          () => (document.querySelector(".doc-notice")?.textContent ?? "").includes("independent"),
          null,
          { timeout: 5_000 },
        );
        const rows = await database.pool.query<{ title: string }>(`select title from artifacts where id = $1`, [
          artifactId,
        ]);
        assert.equal(rows.rows[0]?.title, "Nombre superior");
        assert.equal(writesOf("owner"), 1, `only the header rename writes metadata: ${JSON.stringify(titleWrites)}`);
        assert.equal(writesOf("editor"), 0, "editor never writes metadata");
      } finally {
        await owner.context.close();
        await editor.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "C1 linked H1 keeps title link across empty rewrite, reload, undo, MCP writes and shared permissions",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "H1 Link Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "H1 Link Editor" });
      const readerAccount = await seedTrustedAccount(database, { name: "H1 Link Reader" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const editorCookie = await signInTrustedAccount(apiUrl, uiUrl, editorAccount);
      const readerCookie = await signInTrustedAccount(apiUrl, uiUrl, readerAccount);
      const created = await fetch(`${apiUrl}/api/artifacts/new`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: uiUrl, cookie: ownerCookie },
        body: JSON.stringify({ kind: "doc" }),
      });
      assert.equal(created.status, 201);
      const createdBody = (await created.json()) as { artifactId: string; title: string };
      const artifactId = createdBody.artifactId;
      assert.equal(createdBody.title, "Untitled document");
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'editor')`,
        [artifactId, editorAccount.userId, ownerAccount.userId],
      );
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'reader')`,
        [artifactId, readerAccount.userId, ownerAccount.userId],
      );
      const createdDraft = await draftState(database, artifactId);
      const createdHeading = createdDraft.state.doc.content[0] as { attrs: { nodeId: string; titleLink?: boolean } };
      assert.equal(createdHeading.attrs.titleLink, true, "new documents carry an explicit title link identity");
      const titleId = createdHeading.attrs.nodeId;
      const storedTitle = async (): Promise<string> => {
        const rows = await database.pool.query<{ title: string }>(`select title from artifacts where id = $1`, [
          artifactId,
        ]);
        return rows.rows[0]?.title ?? "";
      };
      const titleWrites: { page: string; body: string }[] = [];
      const watchTitleWrites = (page: Page, label: string): void => {
        page.on("request", (request) => {
          if (request.method() === "PATCH" && request.url().includes(`/api/artifacts/${artifactId}/metadata`)) {
            titleWrites.push({ page: label, body: request.postData() ?? "" });
          }
        });
      };
      const writesOf = (label: string): number => titleWrites.filter((entry) => entry.page === label).length;
      const clearHeading = async (page: Page): Promise<void> => {
        const locator = page.locator(`.doc-editor-content [data-node-id="${titleId}"]`);
        await locator.click();
        await page.waitForFunction(
          () => document.activeElement === document.querySelector(".doc-editor-content"),
          null,
          { timeout: 5_000 },
        );
        await page.keyboard.press("End");
        await page.keyboard.press("Shift+Home");
        await page.waitForFunction(() => (window.getSelection()?.toString() ?? "").length > 0, null, {
          timeout: 5_000,
        });
        await page.waitForTimeout(150);
        await page.keyboard.press("Backspace");
      };
      const owner = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      const editor = await openEditor({ browser, origin: uiUrl, artifactId, cookie: editorCookie });
      const reader = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: readerCookie,
        readOnly: true,
      });
      watchTitleWrites(owner.page, "owner");
      watchTitleWrites(editor.page, "editor");
      watchTitleWrites(reader.page, "reader");
      try {
        assert.equal(await editor.page.getByLabel("Document title").isEditable(), false);
        assert.equal(await reader.page.getByLabel("Document title").count(), 0);
        await owner.page.waitForFunction(
          () => document.activeElement?.getAttribute("aria-label") === "Document title",
          null,
          { timeout: 5_000 },
        );
        await clearHeading(owner.page);
        await waitHeadingText(owner.page, titleId, "");
        await owner.page.waitForTimeout(900);
        assert.equal(await storedTitle(), "Untitled document", "emptying a linked H1 never persists an empty title");
        assert.equal(await readHeaderTitle(owner.page), "Untitled document");
        assert.equal(writesOf("owner"), 0, "emptying the linked H1 sends no metadata write");

        await owner.page.keyboard.type("Nuevo nombre");
        await waitHeadingText(owner.page, titleId, "Nuevo nombre");
        await waitHeaderTitle(owner.page, "Nuevo nombre");
        await waitStoredTitleValue(storedTitle, "Nuevo nombre");
        await waitSaved(owner.page, 20_000);
        assert.equal(
          writesOf("owner"),
          1,
          `rewriting the emptied linked H1 renames once: ${JSON.stringify(titleWrites)}`,
        );

        await owner.page.getByRole("button", { name: "Undo", exact: true }).click();
        await waitHeadingText(owner.page, titleId, "");
        await owner.page.keyboard.type("Nombre tras undo");
        await waitHeadingText(owner.page, titleId, "Nombre tras undo");
        await waitHeaderTitle(owner.page, "Nombre tras undo");
        await waitStoredTitleValue(storedTitle, "Nombre tras undo");
        await waitSaved(owner.page, 20_000);
        assert.equal(
          writesOf("owner"),
          2,
          `undo keeps the link and the rewrite renames once: ${JSON.stringify(titleWrites)}`,
        );

        await owner.page.reload({ waitUntil: "domcontentloaded" });
        await owner.page.waitForSelector(".doc-editor-content");
        await waitHeadingText(owner.page, titleId, "Nombre tras undo", 20_000);
        await owner.page.waitForFunction(
          () =>
            document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
            document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
          null,
          { timeout: 20_000 },
        );
        await placeCaretAtEnd(owner.page, titleId);
        await owner.page.keyboard.type("!");
        await waitHeadingText(owner.page, titleId, "Nombre tras undo!");
        await waitHeaderTitle(owner.page, "Nombre tras undo!");
        await waitStoredTitleValue(storedTitle, "Nombre tras undo!");
        await waitSaved(owner.page, 20_000);
        assert.equal(writesOf("owner"), 3, `reload keeps the linked H1: ${JSON.stringify(titleWrites)}`);

        await clearHeading(owner.page);
        await waitHeadingText(owner.page, titleId, "");
        await owner.page.waitForTimeout(900);
        assert.equal(await storedTitle(), "Nombre tras undo!", "emptying again never persists an empty title");
        await owner.page.reload({ waitUntil: "domcontentloaded" });
        await owner.page.waitForSelector(".doc-editor-content");
        await waitHeadingText(owner.page, titleId, "", 20_000);
        await owner.page.waitForFunction(
          () =>
            document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
            document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
          null,
          { timeout: 20_000 },
        );
        await placeCaretAtEnd(owner.page, titleId);
        await owner.page.keyboard.type("Nombre final");
        await waitHeadingText(owner.page, titleId, "Nombre final");
        await waitHeaderTitle(owner.page, "Nombre final");
        await waitStoredTitleValue(storedTitle, "Nombre final");
        await waitSaved(owner.page, 20_000);
        assert.equal(writesOf("owner"), 4, `empty across reload keeps the link: ${JSON.stringify(titleWrites)}`);

        const mcpToken = await earnToken({
          baseUrl: apiUrl,
          origin: uiUrl,
          cookie: ownerCookie,
          scope: "artifacts:read artifacts:write",
          resource: publicResource({ publicOrigin: uiUrl }),
        });
        const beforeMcp = await draftState(database, artifactId);
        const headingBefore = beforeMcp.state.doc.content[0] as { attrs: { nodeId: string }; content?: unknown[] };
        const textBefore = "Nombre final";
        const mcpEdit = await callMcp(apiUrl, mcpToken, "document_apply", {
          artifactId,
          baseSeq: beforeMcp.seq,
          idempotencyKey: `h1-link-mcp-edit-${randomUUID()}`,
          ops: [
            {
              op: "replace_range",
              target: { nodeId: headingBefore.attrs.nodeId },
              start: 0,
              end: textBefore.length,
              content: [{ type: "text", text: "MCP cambio" }],
            },
          ],
        });
        assert.equal(mcpEdit.replayed, false);
        await waitHeadingText(owner.page, titleId, "MCP cambio", 20_000);
        await waitHeadingText(editor.page, titleId, "MCP cambio", 20_000);
        await waitHeadingText(reader.page, titleId, "MCP cambio", 20_000);
        await owner.page.waitForTimeout(1_000);
        assert.equal(await storedTitle(), "Nombre final", "remote MCP H1 edit does not rename the artifact");
        assert.equal(writesOf("owner"), 4, "remote MCP H1 edit sends no browser metadata write");
        assert.equal(writesOf("editor"), 0);
        assert.equal(writesOf("reader"), 0);

        const mcpRename = await callMcp(apiUrl, mcpToken, "artifact_update_metadata", {
          artifactId,
          title: "Titulo por MCP",
        });
        assert.equal(mcpRename.title, "Titulo por MCP");
        await waitHeaderTitle(owner.page, "Titulo por MCP", 20_000);
        await waitHeaderTitle(editor.page, "Titulo por MCP", 20_000);
        await waitHeaderTitle(reader.page, "Titulo por MCP", 20_000);
        await waitStoredTitleValue(storedTitle, "Titulo por MCP");
        await waitHeadingText(owner.page, titleId, "MCP cambio");
        await owner.page.waitForTimeout(1_000);
        assert.equal(writesOf("owner"), 4, "MCP metadata rename triggers no browser metadata write");
        assert.equal(writesOf("editor"), 0);
        assert.equal(writesOf("reader"), 0);

        await placeCaretAtEnd(editor.page, titleId);
        await editor.page.keyboard.type(" editado");
        await waitHeadingText(owner.page, titleId, "MCP cambio editado", 20_000);
        await waitHeadingText(editor.page, titleId, "MCP cambio editado", 20_000);
        await waitSaved(owner.page, 20_000);
        await waitSaved(editor.page, 20_000);
        assert.equal(await storedTitle(), "Titulo por MCP", "collaborator linked H1 edit never renames");
        assert.equal(writesOf("owner"), 4, "collaborator H1 edit sends no owner metadata write");
        assert.equal(writesOf("editor"), 0);
        const afterEditorEdit = await draftState(database, artifactId);
        const unlinkedHeading = afterEditorEdit.state.doc.content[0] as {
          attrs: { titleLink?: boolean; nodeId: string };
        };
        assert.equal(unlinkedHeading.attrs.nodeId, titleId, "collaborator edit keeps the heading identity");
        assert.equal(unlinkedHeading.attrs.titleLink, undefined, "collaborator edit clears the explicit title link");

        await owner.page.getByLabel("Document title").fill("Nombre desde owner");
        await owner.page.keyboard.press("Enter");
        await waitHeaderTitle(owner.page, "Nombre desde owner");
        await waitHeaderTitle(editor.page, "Nombre desde owner", 20_000);
        await waitHeaderTitle(reader.page, "Nombre desde owner", 20_000);
        await waitStoredTitleValue(storedTitle, "Nombre desde owner");
        await waitHeadingText(owner.page, titleId, "MCP cambio editado");
        await owner.page.waitForFunction(
          () => (document.querySelector(".doc-notice")?.textContent ?? "").includes("independent"),
          null,
          { timeout: 5_000 },
        );
        assert.equal(writesOf("owner"), 5, `owner header rename writes once: ${JSON.stringify(titleWrites)}`);
        assert.equal(writesOf("editor"), 0);
        assert.equal(writesOf("reader"), 0);

        await owner.page.reload({ waitUntil: "domcontentloaded" });
        await editor.page.reload({ waitUntil: "domcontentloaded" });
        await owner.page.waitForSelector(".doc-editor-content");
        await editor.page.waitForSelector(".doc-editor-content");
        await waitHeaderTitle(owner.page, "Nombre desde owner", 20_000);
        await waitHeaderTitle(editor.page, "Nombre desde owner", 20_000);
        await waitHeadingText(owner.page, titleId, "MCP cambio editado", 20_000);
        await waitHeadingText(editor.page, titleId, "MCP cambio editado", 20_000);
        await placeCaretAtEnd(editor.page, titleId);
        await editor.page.keyboard.press("End");
        await editor.page.keyboard.press("Shift+Home");
        await editor.page.keyboard.press("Backspace");
        await editor.page.keyboard.type("Nombre desde owner");
        await waitHeadingText(owner.page, titleId, "Nombre desde owner", 20_000);
        await waitHeadingText(editor.page, titleId, "Nombre desde owner", 20_000);
        await placeCaretAtEnd(owner.page, titleId);
        await owner.page.keyboard.type("!");
        await waitHeadingText(owner.page, titleId, "Nombre desde owner!");
        await waitHeadingText(editor.page, titleId, "Nombre desde owner!");
        await owner.page.waitForTimeout(1_000);
        assert.equal(
          await storedTitle(),
          "Nombre desde owner",
          "an unlinked H1 never relinks after a remote edit that matches the title",
        );
        assert.equal(writesOf("owner"), 5, "unlinked H1 edit sends no metadata write");
        assert.equal(writesOf("editor"), 0);
      } finally {
        await owner.context.close();
        await editor.context.close();
        await reader.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "authenticated reader anchors the visible block across deliveries above, manual scroll, tab switch, deletions and revocation on desktop and mobile",
  { skip: SKIP_BROWSER, timeout: 300_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const databaseNameRow = await database.pool.query<{ name: string }>("select current_database() as name");
      const disposableName = databaseNameRow.rows[0]?.name ?? "";
      assert.match(disposableName, /^artiflow_c1a_browser_[0-9a-f]+$/, "browser harness owns a disposable database");
      assert.notEqual(new URL(apiUrl).port, "8787", "browser test does not use the shared API port");
      assert.notEqual(new URL(uiUrl).port, "5173", "browser test does not use the shared UI port");
      console.log("[reader-anchor] isolation", JSON.stringify({ database: disposableName, apiUrl, uiUrl }));
      const ownerAccount = await seedTrustedAccount(database, { name: "Reader Anchor Owner" });
      const readerAccount = await seedTrustedAccount(database, { name: "Reader Anchor Reader" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const readerCookie = await signInTrustedAccount(apiUrl, uiUrl, readerAccount);
      const mcpToken = await earnToken({
        baseUrl: apiUrl,
        origin: uiUrl,
        cookie: ownerCookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: uiUrl }),
      });
      const viewports = [
        { name: "desktop", width: 1440, height: 900, touch: false },
        { name: "mobile", width: 390, height: 844, touch: true },
      ] as const;
      for (const viewport of viewports) {
        const outline = Array.from({ length: 20 }, (_, index) => ({ label: `Slot ${index}` }));
        const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
          title: `Anclaje lector ${viewport.name}`,
          kind: "doc",
          outline,
          idempotencyKey: `reader-anchor-start-${viewport.name}-${randomUUID()}`,
        });
        assert.equal(started.error, undefined, JSON.stringify(started));
        const artifactId = String(started.artifactId);
        const sessionId = String(started.sessionId);
        const reservations = started.reservations as { id: string; label: string }[];
        assert.equal(reservations.length, outline.length);
        await database.pool.query(
          `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'reader')`,
          [artifactId, readerAccount.userId, ownerAccount.userId],
        );
        const paragraphText = (index: number, prefix = `Bloque ${index}`): string =>
          `${prefix} ${"texto largo ".repeat(45)}\n`;
        const initial = await callMcp(apiUrl, mcpToken, "document_apply", {
          artifactId,
          baseSeq: (await draftState(database, artifactId)).seq,
          idempotencyKey: `reader-anchor-initial-${viewport.name}-${randomUUID()}`,
          ops: [
            { op: "replace_markdown", node: { nodeId: reservations[0]!.id }, markdown: paragraphText(0) },
            ...reservations.slice(6).map((entry, offset) => ({
              op: "replace_markdown",
              node: { nodeId: entry.id },
              markdown: paragraphText(offset + 6),
            })),
          ],
          generation: { sessionId },
        });
        assert.equal(initial.error, undefined, JSON.stringify(initial));
        const reader = await openEditor({
          browser,
          origin: uiUrl,
          artifactId,
          cookie: readerCookie,
          readOnly: true,
          viewport: { width: viewport.width, height: viewport.height },
          touch: viewport.touch,
        });
        try {
          const readerLoads: number[] = [];
          reader.page.on("load", () => readerLoads.push(Date.now()));
          const documentRequests: number[] = [];
          reader.page.on("request", (request) => {
            if (request.method() === "GET" && request.url().includes(`/api/artifacts/${artifactId}/document`)) {
              documentRequests.push(Date.now());
            }
          });
          await reader.page.waitForFunction(
            () => {
              const text = document.querySelector(".doc-editor-content")?.textContent ?? "";
              return text.includes("Bloque 0") && text.includes("Bloque 11") && text.includes("Bloque 19");
            },
            null,
            { timeout: 20_000 },
          );
          const anchorId = reservations[11]!.id;
          await scrollReaderBlockToTop(reader.page, anchorId);
          const selected = await selectReaderBlockText(reader.page, anchorId, 2, 9);
          assert.equal(selected.text.length, 7);
          const selectionBefore = await readReaderSelection(reader.page);
          const anchorTop = await firstVisibleReaderBlock(reader.page);
          assert.equal(anchorTop?.id, anchorId, `${viewport.name}: block 11 is the first visible block`);
          const offsetBefore = await readerBlockOffset(reader.page, anchorId);
          assert.ok(offsetBefore !== null);
          for (let step = 1; step <= 3; step += 1) {
            const marker = `Entrega superior ${viewport.name} ${step}`;
            const delivery = await callMcp(apiUrl, mcpToken, "document_apply", {
              artifactId,
              baseSeq: (await draftState(database, artifactId)).seq,
              idempotencyKey: `reader-anchor-top-${viewport.name}-${step}-${randomUUID()}`,
              ops: [
                {
                  op: "replace_markdown",
                  node: { nodeId: reservations[step]!.id },
                  markdown: paragraphText(step, marker),
                },
              ],
              generation: { sessionId },
            });
            assert.equal(delivery.error, undefined, JSON.stringify(delivery));
            await readerTextIncludes(reader.page, marker);
            await reader.page.waitForTimeout(140);
            const offsetAfter = await readerBlockOffset(reader.page, anchorId);
            assert.ok(offsetAfter !== null);
            const selectionAfter = await readReaderSelection(reader.page);
            console.log(
              "[reader-anchor]",
              viewport.name,
              JSON.stringify({
                step: `delivery-above-${step}`,
                anchorId,
                offsetBefore,
                offsetAfter,
                shift: Math.round((offsetAfter - offsetBefore) * 100) / 100,
                selectionKept: JSON.stringify(selectionAfter) === JSON.stringify(selectionBefore),
              }),
            );
            assert.ok(
              Math.abs(offsetAfter - offsetBefore) <= 1.5,
              `${viewport.name}: delivery ${step} above kept the visible block offset (${offsetBefore} -> ${offsetAfter})`,
            );
            assert.deepEqual(
              selectionAfter,
              selectionBefore,
              `${viewport.name}: delivery ${step} kept reader selection`,
            );
          }
          const manualAnchorId = reservations[12]!.id;
          await scrollReaderBlockToTop(reader.page, manualAnchorId);
          const manualTop = await firstVisibleReaderBlock(reader.page);
          assert.equal(manualTop?.id, manualAnchorId, `${viewport.name}: manual scroll lands on block 12`);
          const manualOffsetBefore = await readerBlockOffset(reader.page, manualAnchorId);
          assert.ok(manualOffsetBefore !== null);
          const manualMarker = `Entrega manual ${viewport.name}`;
          const manualDelivery = await callMcp(apiUrl, mcpToken, "document_apply", {
            artifactId,
            baseSeq: (await draftState(database, artifactId)).seq,
            idempotencyKey: `reader-anchor-manual-${viewport.name}-${randomUUID()}`,
            ops: [
              {
                op: "replace_markdown",
                node: { nodeId: reservations[4]!.id },
                markdown: paragraphText(4, manualMarker),
              },
            ],
            generation: { sessionId },
          });
          assert.equal(manualDelivery.error, undefined, JSON.stringify(manualDelivery));
          await readerTextIncludes(reader.page, manualMarker);
          await reader.page.waitForTimeout(140);
          const manualOffsetAfter = await readerBlockOffset(reader.page, manualAnchorId);
          assert.ok(manualOffsetAfter !== null);
          const manualSelection = await readReaderSelection(reader.page);
          console.log(
            "[reader-anchor]",
            viewport.name,
            JSON.stringify({
              step: "manual-scroll-delivery-above",
              anchorId: manualAnchorId,
              offsetBefore: manualOffsetBefore,
              offsetAfter: manualOffsetAfter,
              shift: Math.round((manualOffsetAfter - manualOffsetBefore) * 100) / 100,
              selectionKept: JSON.stringify(manualSelection) === JSON.stringify(selectionBefore),
            }),
          );
          assert.ok(
            Math.abs(manualOffsetAfter - manualOffsetBefore) <= 1.5,
            `${viewport.name}: delivery above kept the manually scrolled block offset (${manualOffsetBefore} -> ${manualOffsetAfter})`,
          );
          assert.deepEqual(manualSelection, selectionBefore, `${viewport.name}: manual scroll kept reader selection`);
          const tabAnchorId = reservations[15]!.id;
          await scrollReaderBlockToTop(reader.page, tabAnchorId);
          const tabTop = await firstVisibleReaderBlock(reader.page);
          assert.equal(tabTop?.id, tabAnchorId, `${viewport.name}: block 15 is visible before the tab switch`);
          const tabOffsetBefore = await readerBlockOffset(reader.page, tabAnchorId);
          assert.ok(tabOffsetBefore !== null);
          assert.equal(await setReaderPageHidden(reader.page, true), "hidden");
          await reader.page.waitForTimeout(250);
          const hiddenMarker = `Entrega en otra pestana ${viewport.name}`;
          const hiddenDelivery = await callMcp(apiUrl, mcpToken, "document_apply", {
            artifactId,
            baseSeq: (await draftState(database, artifactId)).seq,
            idempotencyKey: `reader-anchor-hidden-${viewport.name}-${randomUUID()}`,
            ops: [
              {
                op: "replace_markdown",
                node: { nodeId: reservations[5]!.id },
                markdown: paragraphText(5, hiddenMarker),
              },
            ],
            generation: { sessionId, close: true },
          });
          assert.equal(hiddenDelivery.error, undefined, JSON.stringify(hiddenDelivery));
          await reader.page.waitForTimeout(1_450);
          assert.equal(
            (await reader.page.locator(".doc-editor-content").innerText()).includes(hiddenMarker),
            false,
            `${viewport.name}: hidden browser tab pauses reader polling`,
          );
          assert.equal(await setReaderPageHidden(reader.page, false), "visible");
          await readerTextIncludes(reader.page, hiddenMarker, 12_000);
          await reader.page.waitForTimeout(140);
          const tabOffsetAfter = await readerBlockOffset(reader.page, tabAnchorId);
          assert.ok(tabOffsetAfter !== null);
          const tabSelection = await readReaderSelection(reader.page);
          console.log(
            "[reader-anchor]",
            viewport.name,
            JSON.stringify({
              step: "tab-switch-delivery-above",
              anchorId: tabAnchorId,
              offsetBefore: tabOffsetBefore,
              offsetAfter: tabOffsetAfter,
              shift: Math.round((tabOffsetAfter - tabOffsetBefore) * 100) / 100,
              selectionKept: JSON.stringify(tabSelection) === JSON.stringify(selectionBefore),
            }),
          );
          assert.ok(
            Math.abs(tabOffsetAfter - tabOffsetBefore) <= 1.5,
            `${viewport.name}: delivery above kept the block offset after the tab switch (${tabOffsetBefore} -> ${tabOffsetAfter})`,
          );
          assert.deepEqual(tabSelection, selectionBefore, `${viewport.name}: tab switch kept reader selection`);
          const aboveDeleteId = reservations[14]!.id;
          const deleteAbove = await callMcp(apiUrl, mcpToken, "document_apply", {
            artifactId,
            baseSeq: (await draftState(database, artifactId)).seq,
            idempotencyKey: `reader-anchor-delete-above-${viewport.name}-${randomUUID()}`,
            ops: [{ op: "delete_node", node: { nodeId: aboveDeleteId } }],
          });
          assert.equal(deleteAbove.error, undefined, JSON.stringify(deleteAbove));
          await waitReaderBlockGone(reader.page, aboveDeleteId);
          await reader.page.waitForTimeout(140);
          const tabOffsetAfterDeleteAbove = await readerBlockOffset(reader.page, tabAnchorId);
          assert.ok(tabOffsetAfterDeleteAbove !== null);
          console.log(
            "[reader-anchor]",
            viewport.name,
            JSON.stringify({
              step: "delete-above",
              anchorId: tabAnchorId,
              offsetBefore: tabOffsetBefore,
              offsetAfter: tabOffsetAfterDeleteAbove,
              shift: Math.round((tabOffsetAfterDeleteAbove - tabOffsetBefore) * 100) / 100,
            }),
          );
          assert.ok(
            Math.abs(tabOffsetAfterDeleteAbove - tabOffsetBefore) <= 1.5,
            `${viewport.name}: deleting a block above kept the visible block offset (${tabOffsetBefore} -> ${tabOffsetAfterDeleteAbove})`,
          );
          assert.deepEqual(
            await readReaderSelection(reader.page),
            selectionBefore,
            `${viewport.name}: deletion above kept reader selection`,
          );
          const nextAnchorId = reservations[16]!.id;
          const nextOffsetBefore = await readerBlockOffset(reader.page, nextAnchorId);
          assert.ok(nextOffsetBefore !== null);
          const deleteAnchor = await callMcp(apiUrl, mcpToken, "document_apply", {
            artifactId,
            baseSeq: (await draftState(database, artifactId)).seq,
            idempotencyKey: `reader-anchor-delete-anchor-${viewport.name}-${randomUUID()}`,
            ops: [{ op: "delete_node", node: { nodeId: tabAnchorId } }],
          });
          assert.equal(deleteAnchor.error, undefined, JSON.stringify(deleteAnchor));
          await waitReaderBlockGone(reader.page, tabAnchorId);
          await reader.page.waitForTimeout(140);
          const nextOffsetAfter = await readerBlockOffset(reader.page, nextAnchorId);
          assert.ok(nextOffsetAfter !== null);
          console.log(
            "[reader-anchor]",
            viewport.name,
            JSON.stringify({
              step: "delete-anchored-block",
              deletedAnchorId: tabAnchorId,
              nextAnchorId,
              offsetBefore: nextOffsetBefore,
              offsetAfter: nextOffsetAfter,
              shift: Math.round((nextOffsetAfter - nextOffsetBefore) * 100) / 100,
            }),
          );
          assert.ok(
            Math.abs(nextOffsetAfter - nextOffsetBefore) <= 1.5,
            `${viewport.name}: deleting the anchored block kept the next visible block offset (${nextOffsetBefore} -> ${nextOffsetAfter})`,
          );
          assert.deepEqual(
            await readReaderSelection(reader.page),
            selectionBefore,
            `${viewport.name}: anchor deletion kept reader selection`,
          );
          await database.pool.query(
            `delete from "artifactShares" where "artifactId" = $1 and "sharedWithUserId" = $2`,
            [artifactId, readerAccount.userId],
          );
          await reader.page.waitForFunction(
            () => {
              const heading = document.querySelector("main h1")?.textContent ?? "";
              return /no longer have access|doesn.t exist|don.t have access/i.test(heading);
            },
            null,
            { timeout: 20_000 },
          );
          const requestsAtRevoke = documentRequests.length;
          const postRevokeText = `Texto posterior a revocacion ${viewport.name}`;
          const postRevoke = await callMcp(apiUrl, mcpToken, "document_apply", {
            artifactId,
            baseSeq: (await draftState(database, artifactId)).seq,
            idempotencyKey: `reader-anchor-revoke-${viewport.name}-${randomUUID()}`,
            ops: [{ op: "insert_markdown", parent: "doc", index: 0, markdown: `${postRevokeText}\n` }],
          });
          assert.equal(postRevoke.error, undefined, JSON.stringify(postRevoke));
          await reader.page.waitForTimeout(1_800);
          assert.equal(documentRequests.length, requestsAtRevoke, `${viewport.name}: revoked reader stops polling`);
          const bodyAfterRevoke = await reader.page.locator("body").innerText();
          assert.equal(
            bodyAfterRevoke.includes(postRevokeText),
            false,
            `${viewport.name}: revoked reader gets no new content`,
          );
          assert.equal(
            bodyAfterRevoke.includes("Bloque 0"),
            false,
            `${viewport.name}: revoked reader hides document content`,
          );
          const accessHidden = await reader.page.evaluate(() => {
            const wrapper = document.querySelector("[data-access-view]");
            return wrapper === null || wrapper.hasAttribute("hidden");
          });
          assert.equal(
            accessHidden,
            true,
            `${viewport.name}: revoked reader content is hidden behind the access screen`,
          );
          assert.equal(readerLoads.length, 0, `${viewport.name}: reader stayed on the same document without reloads`);
        } finally {
          await reader.context.close();
        }
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "D2 badge click and touch write into that reservation without touching H1 or title, and keyboard undo restores pending atomically with no marker or reader leak",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "D2 Badge Owner" });
      const readerAccount = await seedTrustedAccount(database, { name: "D2 Badge Reader" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const readerCookie = await signInTrustedAccount(apiUrl, uiUrl, readerAccount);
      const mcpToken = await earnToken({
        baseUrl: apiUrl,
        origin: uiUrl,
        cookie: ownerCookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: uiUrl }),
      });
      const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
        title: "Propuesta",
        kind: "doc",
        outline: [{ label: "Resumen" }, { label: "Alcance" }, { label: "Cierre" }],
        idempotencyKey: `badge-start-${randomUUID()}`,
      });
      const artifactId = String(started.artifactId);
      const reservations = started.reservations as { id: string; label: string }[];
      const [resumen, alcance, cierre] = reservations;
      assert.ok(resumen !== undefined && alcance !== undefined && cierre !== undefined);
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'reader')`,
        [artifactId, readerAccount.userId, ownerAccount.userId],
      );
      const undoKey = process.platform === "darwin" ? "Meta+z" : "Control+z";
      const owner = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      const page = owner.page;
      await waitReservationPendingBadge(page, resumen.id, "Resumen");
      await waitReservationPendingBadge(page, alcance.id, "Alcance");
      await waitReservationPendingBadge(page, cierre.id, "Cierre");
      const titleInput = page.locator('input[aria-label="Document title"]');
      assert.equal(await page.locator(".doc-editor-content h1").textContent(), "Propuesta");
      assert.equal(await titleInput.inputValue(), "Propuesta");

      await page.locator(".doc-editor-content h1").click();
      await page.keyboard.press("End");
      const resumenCenter = await reservationBadgeCenter(page, resumen.id);
      await page.mouse.click(resumenCenter.x, resumenCenter.y);
      await page.keyboard.type("Humano");
      await page.waitForTimeout(700);
      await page.keyboard.type(" más");
      await waitDraftBlockText(database, artifactId, resumen.id, "Humano más");
      await waitSaved(page, 20_000);
      assert.equal(await page.locator(".doc-editor-content h1").textContent(), "Propuesta", "H1 stays intact");
      assert.equal(await titleInput.inputValue(), "Propuesta", "document title stays intact");
      assert.equal(
        await page.evaluate(
          (id) => document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent,
          resumen.id,
        ),
        "Humano más",
        "typing after the badge click lands in that reservation",
      );
      await waitReservationPendingBadge(page, alcance.id, "Alcance");
      await waitReservationPendingBadge(page, cierre.id, "Cierre");
      assert.equal((await page.locator(".doc-editor-content").innerText()).includes("[!pending]"), false);
      await waitLiveReservationState(apiUrl, ownerCookie, artifactId, resumen.id, "withdrawn");
      const readerBeforeUndo = JSON.stringify(await readerDocumentJson(apiUrl, readerCookie, artifactId));
      assert.equal(readerBeforeUndo.includes("[!pending]"), false);
      assert.equal(readerBeforeUndo.includes("Resumen"), false, "reader never sees the pending reservation");

      await page.keyboard.press(undoKey);
      await waitReservationPendingBadge(page, resumen.id, "Resumen");
      const afterUndoInner = await page.locator(".doc-editor-content").innerText();
      assert.equal(afterUndoInner.includes("[!pending]"), false, "undo leaves no literal marker");
      assert.equal(afterUndoInner.includes("Humano"), false, "undo leaves no stray text");
      assert.equal(await page.locator(".doc-editor-content h1").textContent(), "Propuesta", "undo keeps H1");
      assert.equal(await titleInput.inputValue(), "Propuesta", "undo keeps the title");
      await waitReservationPendingBadge(page, alcance.id, "Alcance");
      await waitReservationPendingBadge(page, cierre.id, "Cierre");
      await waitLiveReservationState(apiUrl, ownerCookie, artifactId, resumen.id, "pending");
      await waitDraftBlockText(database, artifactId, resumen.id, "[!pending] Resumen");
      await waitSaved(page, 20_000);
      const readerAfterUndo = JSON.stringify(await readerDocumentJson(apiUrl, readerCookie, artifactId));
      assert.equal(readerAfterUndo.includes("[!pending]"), false);
      assert.equal(readerAfterUndo.includes("Resumen"), false);
      assert.equal(readerAfterUndo.includes("Humano"), false);
      assert.equal(readerAfterUndo.includes('"text":"H"'), false, "reader never sees a stray letter");

      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
      await waitReservationPendingBadge(page, resumen.id, "Resumen");
      const afterReloadInner = await page.locator(".doc-editor-content").innerText();
      assert.equal(afterReloadInner.includes("[!pending]"), false);
      assert.equal(afterReloadInner.includes("Humano"), false);
      assert.equal(await page.locator(".doc-editor-content h1").textContent(), "Propuesta");
      assert.equal(await titleInput.inputValue(), "Propuesta");
      await owner.context.close();

      const mobile = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: ownerCookie,
        touch: true,
        viewport: { width: 390, height: 844 },
      });
      const mobilePage = mobile.page;
      await waitReservationPendingBadge(mobilePage, alcance.id, "Alcance");
      const mobileResumen = await reservationBadgeCenter(mobilePage, alcance.id);
      await mobilePage.touchscreen.tap(mobileResumen.x, mobileResumen.y);
      await mobilePage.keyboard.type("Toque");
      await waitDraftBlockText(database, artifactId, alcance.id, "Toque");
      await waitSaved(mobilePage, 20_000);
      assert.equal(await mobilePage.locator(".doc-editor-content h1").textContent(), "Propuesta", "touch keeps H1");
      assert.equal(await mobilePage.locator('input[aria-label="Document title"]').inputValue(), "Propuesta");
      await waitReservationPendingBadge(mobilePage, resumen.id, "Resumen");
      await waitReservationPendingBadge(mobilePage, cierre.id, "Cierre");
      await waitLiveReservationState(apiUrl, ownerCookie, artifactId, alcance.id, "withdrawn");
      await mobilePage.keyboard.press(undoKey);
      await waitReservationPendingBadge(mobilePage, alcance.id, "Alcance");
      const mobileAfterUndo = await mobilePage.locator(".doc-editor-content").innerText();
      assert.equal(mobileAfterUndo.includes("[!pending]"), false, "touch undo leaves no literal marker");
      assert.equal(mobileAfterUndo.includes("Toque"), false, "touch undo leaves no stray text");
      await waitLiveReservationState(apiUrl, ownerCookie, artifactId, alcance.id, "pending");
      await waitDraftBlockText(database, artifactId, alcance.id, "[!pending] Alcance");
      const readerAfterTouchUndo = JSON.stringify(await readerDocumentJson(apiUrl, readerCookie, artifactId));
      assert.equal(readerAfterTouchUndo.includes("[!pending]"), false);
      assert.equal(readerAfterTouchUndo.includes("Toque"), false);
      assert.equal(readerAfterTouchUndo.includes("Alcance"), false);
      await mobilePage.reload({ waitUntil: "domcontentloaded" });
      await mobilePage.waitForSelector(".doc-editor-content", { timeout: 10_000 });
      await waitReservationPendingBadge(mobilePage, alcance.id, "Alcance");
      assert.equal((await mobilePage.locator(".doc-editor-content").innerText()).includes("[!pending]"), false);
      await mobile.context.close();
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "D2 late MCP delivery lands after undo revival, undo keeps a consumed reservation delivered, and close plus reload stay clean with DB",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "D2 Late Owner" });
      const readerAccount = await seedTrustedAccount(database, { name: "D2 Late Reader" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const readerCookie = await signInTrustedAccount(apiUrl, uiUrl, readerAccount);
      const mcpToken = await earnToken({
        baseUrl: apiUrl,
        origin: uiUrl,
        cookie: ownerCookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: uiUrl }),
      });
      const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
        title: "Entrega",
        kind: "doc",
        outline: [{ label: "Resumen" }, { label: "Alcance" }, { label: "Cierre" }],
        idempotencyKey: `late-start-${randomUUID()}`,
      });
      const artifactId = String(started.artifactId);
      const sessionId = String(started.sessionId);
      const reservations = started.reservations as { id: string; label: string }[];
      const [resumen, alcance, cierre] = reservations;
      assert.ok(resumen !== undefined && alcance !== undefined && cierre !== undefined);
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'reader')`,
        [artifactId, readerAccount.userId, ownerAccount.userId],
      );
      const owner = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      const page = owner.page;
      await waitReservationPendingBadge(page, resumen.id, "Resumen");
      const resumenCenter = await reservationBadgeCenter(page, resumen.id);
      await page.mouse.click(resumenCenter.x, resumenCenter.y);
      await page.keyboard.type("Humano");
      await waitDraftBlockText(database, artifactId, resumen.id, "Humano");
      await waitSaved(page, 20_000);
      await waitLiveReservationState(apiUrl, ownerCookie, artifactId, resumen.id, "withdrawn");
      const refused = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId,
        baseSeq: (await draftState(database, artifactId)).seq,
        idempotencyKey: `late-refused-${randomUUID()}`,
        ops: [{ op: "replace_markdown", node: { nodeId: resumen.id }, markdown: "Tardia antes de deshacer.\n" }],
        generation: { sessionId },
      });
      assert.notEqual(
        refused.error,
        undefined,
        `late delivery into the human-owned reservation is refused: ${JSON.stringify(refused).slice(0, 400)}`,
      );
      assert.equal(JSON.stringify(refused).includes("withdrawn"), true);

      await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
      await waitReservationPendingBadge(page, resumen.id, "Resumen");
      await waitLiveReservationState(apiUrl, ownerCookie, artifactId, resumen.id, "pending");

      const lateDelivery = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId,
        baseSeq: (await draftState(database, artifactId)).seq,
        idempotencyKey: `late-delivery-${randomUUID()}`,
        ops: [{ op: "replace_markdown", node: { nodeId: resumen.id }, markdown: "Entrega tardia MCP.\n" }],
        generation: { sessionId },
      });
      assert.equal(lateDelivery.error, undefined, JSON.stringify(lateDelivery));
      await page.waitForFunction(
        (id) =>
          document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Entrega tardia MCP.",
        resumen.id,
        { timeout: 20_000 },
      );
      await waitDraftBlockText(database, artifactId, resumen.id, "Entrega tardia MCP.");
      const readerAfterDelivery = JSON.stringify(await readerDocumentJson(apiUrl, readerCookie, artifactId));
      assert.equal(readerAfterDelivery.includes("Entrega tardia MCP."), true);
      assert.equal(readerAfterDelivery.includes("[!pending]"), false);
      assert.equal(readerAfterDelivery.includes("Humano"), false);

      const alcanceCenter = await reservationBadgeCenter(page, alcance.id);
      await page.mouse.click(alcanceCenter.x, alcanceCenter.y);
      await page.keyboard.type("Alcance humano");
      await waitDraftBlockText(database, artifactId, alcance.id, "Alcance humano");
      await waitSaved(page, 20_000);
      await waitLiveReservationState(apiUrl, ownerCookie, artifactId, alcance.id, "withdrawn");
      const consumedDelivery = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId,
        baseSeq: (await draftState(database, artifactId)).seq,
        idempotencyKey: `consumed-delivery-${randomUUID()}`,
        ops: [{ op: "replace_markdown", node: { nodeId: cierre.id }, markdown: "Cierre consumido.\n" }],
        generation: { sessionId },
      });
      assert.equal(consumedDelivery.error, undefined, JSON.stringify(consumedDelivery));
      await waitDraftBlockText(database, artifactId, cierre.id, "Cierre consumido.");
      await waitLiveReservationState(apiUrl, ownerCookie, artifactId, cierre.id, "completed");
      await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
      await waitReservationPendingBadge(page, alcance.id, "Alcance");
      assert.equal(
        await page.evaluate(
          (id) => document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent,
          cierre.id,
        ),
        "Cierre consumido.",
        "undo never overwrites a consumed reservation",
      );
      assert.equal(
        await page.evaluate(
          (id) =>
            document
              .querySelector(`.doc-editor-content [data-node-id="${id}"]`)
              ?.getAttribute("data-reservation-state"),
          cierre.id,
        ),
        null,
        "consumed reservation is not decorated as pending",
      );
      await waitLiveReservationState(apiUrl, ownerCookie, artifactId, alcance.id, "pending");
      await waitDraftBlockText(database, artifactId, alcance.id, "[!pending] Alcance");
      await waitDraftBlockText(database, artifactId, cierre.id, "Cierre consumido.");
      assert.equal((await page.locator(".doc-editor-content").innerText()).includes("[!pending]"), false);
      const readerAfterUndo = JSON.stringify(await readerDocumentJson(apiUrl, readerCookie, artifactId));
      assert.equal(readerAfterUndo.includes("Cierre consumido."), true);
      assert.equal(readerAfterUndo.includes("Alcance humano"), false);
      assert.equal(readerAfterUndo.includes("[!pending]"), false);

      const closing = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId,
        baseSeq: (await draftState(database, artifactId)).seq,
        idempotencyKey: `late-close-${randomUUID()}`,
        ops: [{ op: "replace_markdown", node: { nodeId: alcance.id }, markdown: "Alcance final.\n" }],
        generation: { sessionId, close: true },
      });
      assert.equal(closing.error, undefined, JSON.stringify(closing));
      await waitLiveGenerationStatus(apiUrl, ownerCookie, artifactId, "completed");
      await page.waitForFunction(
        (id) => document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Alcance final.",
        alcance.id,
        { timeout: 20_000 },
      );
      const closedInner = await page.locator(".doc-editor-content").innerText();
      assert.equal(closedInner.includes("[!pending]"), false);
      assert.equal(closedInner.includes("Alcance humano"), false);
      assert.equal(closedInner.includes("Entrega tardia MCP."), true);
      assert.equal(closedInner.includes("Cierre consumido."), true);
      assert.equal(closedInner.includes("Alcance final."), true);
      const closedDraft = await waitDraftBlockText(database, artifactId, alcance.id, "Alcance final.");
      assert.equal(draftBlockTextOf(closedDraft.state, resumen.id), "Entrega tardia MCP.");
      assert.equal(draftBlockTextOf(closedDraft.state, cierre.id), "Cierre consumido.");
      const readerClosed = JSON.stringify(await readerDocumentJson(apiUrl, readerCookie, artifactId));
      assert.equal(readerClosed.includes("Alcance final."), true);
      assert.equal(readerClosed.includes("Entrega tardia MCP."), true);
      assert.equal(readerClosed.includes("Cierre consumido."), true);
      assert.equal(readerClosed.includes("[!pending]"), false);
      assert.equal(readerClosed.includes("Alcance humano"), false);

      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
      const reloadedInner = await page.locator(".doc-editor-content").innerText();
      assert.equal(reloadedInner.includes("[!pending]"), false);
      assert.equal(reloadedInner.includes("Entrega tardia MCP."), true);
      assert.equal(reloadedInner.includes("Alcance final."), true);
      assert.equal(reloadedInner.includes("Cierre consumido."), true);
      assert.equal(reloadedInner.includes("Alcance humano"), false);
      await owner.context.close();
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

const openLibrarySession = async (input: {
  browser: Browser;
  origin: string;
  cookie: string;
  viewport?: { width: number; height: number };
  touch?: boolean;
  minimumRows: number;
}): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await input.browser.newContext({
    viewport: input.viewport ?? { width: 900, height: 700 },
    ...(input.touch === true ? { hasTouch: true, isMobile: true } : {}),
  });
  const separator = input.cookie.indexOf("=");
  await context.addCookies([
    {
      name: input.cookie.slice(0, separator),
      value: input.cookie.slice(separator + 1),
      domain: "127.0.0.1",
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage();
  await page.goto(`${input.origin}/`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Library" }).waitFor({ timeout: 20_000 });
  await page.waitForFunction(
    (minimum) => document.querySelectorAll('[role="row"]').length >= minimum,
    input.minimumRows,
    { timeout: 20_000 },
  );
  return { context, page };
};

type LibraryMenuItemHit = { text: string; insideMenu: boolean; hitTag: string; hitClass: string };
type LibraryMenuReport = { overlappingTiles: number; items: LibraryMenuItemHit[] };

const libraryMenuHitReport = (page: Page): Promise<LibraryMenuReport | null> =>
  page.evaluate(() => {
    const menu = document.querySelector('[role="menu"]');
    if (menu === null) return null;
    const menuRect = menu.getBoundingClientRect();
    const overlappingTiles = Array.from(document.querySelectorAll(".file-tile")).filter((tile) => {
      const rect = tile.getBoundingClientRect();
      return (
        rect.right > menuRect.left &&
        rect.left < menuRect.right &&
        rect.bottom > menuRect.top &&
        rect.top < menuRect.bottom
      );
    }).length;
    const items = Array.from(menu.querySelectorAll('[role="menuitem"]')).map((item) => {
      const rect = item.getBoundingClientRect();
      const hit: BrowserElement | null = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      return {
        text: (item.textContent ?? "").trim(),
        insideMenu: hit !== null && hit.closest('[role="menu"]') === menu,
        hitTag: hit?.tagName ?? "",
        hitClass: typeof hit?.className === "string" ? hit.className : "",
      };
    });
    return { overlappingTiles, items };
  });

const assertLibraryMenuReachable = (report: LibraryMenuReport | null, label: string): void => {
  assert.ok(report !== null, `${label}: menu is open`);
  assert.ok(report.overlappingTiles > 0, `${label}: fixture menu overlaps a neighboring preview tile`);
  for (const name of ["Open", "Share…", "Delete…"]) {
    const hit: LibraryMenuItemHit | undefined = report.items.find((item) => item.text === name);
    assert.ok(hit !== undefined, `${label}: ${name} is offered`);
    assert.equal(
      hit.insideMenu,
      true,
      `${label}: ${name} receives pointer events instead of the preview tile (${JSON.stringify(report)})`,
    );
  }
};

test(
  "C1d library card actions menu stays reachable over the preview tile with mouse, keyboard and touch",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const databaseNameRow = await database.pool.query<{ name: string }>(`select current_database() as name`);
      const disposableName = databaseNameRow.rows[0]?.name ?? "";
      assert.match(disposableName, /^artiflow_c1a_browser_[0-9a-f]+$/, "browser harness owns a disposable database");
      assert.notEqual(new URL(apiUrl).port, "8787", "browser test does not use the shared API port");
      assert.notEqual(new URL(uiUrl).port, "5173", "browser test does not use the shared UI port");
      assert.notEqual(new URL(apiUrl).port, new URL(uiUrl).port, "API and UI use distinct ephemeral ports");
      console.log("[c1d] isolation", JSON.stringify({ database: disposableName, apiUrl, uiUrl }));
      const ownerAccount = await seedTrustedAccount(database, { name: "C1d Library Owner" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const state = okState(
        rawState([
          heading(nodeIdOf(1201), "Doc biblioteca", 1, { titleLink: true }),
          paragraph(nodeIdOf(1202), "Cuerpo"),
        ]),
      );
      const fillers: string[] = [];
      for (const index of [1, 2, 3]) {
        fillers.push(
          await seedArtifact(database.pool, {
            ownerId: ownerAccount.userId,
            state,
            title: `Filler doc ${index}`,
          }),
        );
      }
      const targetTitle = "Doc biblioteca";
      const targetId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        state,
        title: targetTitle,
      });
      const base = Date.now() - 60_000;
      const stamps = new Map<string, string>([
        [targetId, new Date(base + 3000).toISOString()],
        [fillers[0]!, new Date(base + 2000).toISOString()],
        [fillers[1]!, new Date(base + 1000).toISOString()],
        [fillers[2]!, new Date(base).toISOString()],
      ]);
      for (const [artifactId, stamp] of stamps) {
        await database.pool.query(`update artifacts set "createdAt" = $2, "updatedAt" = $2 where id = $1`, [
          artifactId,
          stamp,
        ]);
      }

      const desktop = await openLibrarySession({
        browser,
        origin: uiUrl,
        cookie: ownerCookie,
        viewport: { width: 900, height: 700 },
        minimumRows: 4,
      });
      try {
        const page = desktop.page;
        const trigger = page.getByRole("button", { name: `More actions for ${targetTitle}` });
        await trigger.click();
        await page.getByRole("menu").waitFor({ state: "visible", timeout: 5_000 });
        assertLibraryMenuReachable(await libraryMenuHitReport(page), "mouse");
        await page.getByRole("menuitem", { name: "Share…" }).click({ timeout: 5_000 });
        const shareDialog = page.getByRole("dialog");
        await shareDialog.waitFor({ state: "visible", timeout: 5_000 });
        assert.match(await shareDialog.innerText(), /Share/);
        await page.keyboard.press("Escape");
        await shareDialog.waitFor({ state: "hidden", timeout: 5_000 });
        await page.waitForFunction(
          (title) => document.activeElement?.getAttribute("aria-label") === `More actions for ${title}`,
          targetTitle,
          { timeout: 5_000 },
        );

        await trigger.focus();
        await page.keyboard.press("Enter");
        await page.getByRole("menu").waitFor({ state: "visible", timeout: 5_000 });
        const keyboardReport = await libraryMenuHitReport(page);
        assertLibraryMenuReachable(keyboardReport, "keyboard");
        await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Open", null, {
          timeout: 5_000,
        });
        await page.keyboard.press("ArrowDown");
        await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Share…", null, {
          timeout: 5_000,
        });
        await page.keyboard.press("Enter");
        const keyboardDialog = page.getByRole("dialog");
        await keyboardDialog.waitFor({ state: "visible", timeout: 5_000 });
        assert.match(await keyboardDialog.innerText(), /Share/);
        await page.keyboard.press("Escape");
        await keyboardDialog.waitFor({ state: "hidden", timeout: 5_000 });
      } finally {
        await desktop.context.close();
      }

      const touch = await openLibrarySession({
        browser,
        origin: uiUrl,
        cookie: ownerCookie,
        viewport: { width: 390, height: 844 },
        touch: true,
        minimumRows: 4,
      });
      try {
        const page = touch.page;
        const trigger = page.getByRole("button", { name: `More actions for ${targetTitle}` });
        await trigger.tap();
        await page.getByRole("menu").waitFor({ state: "visible", timeout: 5_000 });
        assertLibraryMenuReachable(await libraryMenuHitReport(page), "touch");
        await page.getByRole("menuitem", { name: "Share…" }).tap({ timeout: 5_000 });
        const dialog = page.getByRole("dialog");
        await dialog.waitFor({ state: "visible", timeout: 5_000 });
        assert.match(await dialog.innerText(), /Share/);
      } finally {
        await touch.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "C1c undo and redo keep a settled linked rename in step across two sessions and reload without touching independent headings or other changes",
  { skip: SKIP_BROWSER, timeout: 300_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const databaseNameRow = await database.pool.query<{ name: string }>(`select current_database() as name`);
      const disposableName = databaseNameRow.rows[0]?.name ?? "";
      assert.match(disposableName, /^artiflow_c1a_browser_[0-9a-f]+$/, "browser harness owns a disposable database");
      assert.notEqual(new URL(apiUrl).port, "8787", "browser test does not use the shared API port");
      assert.notEqual(new URL(uiUrl).port, "5173", "browser test does not use the shared UI port");
      assert.notEqual(new URL(apiUrl).port, new URL(uiUrl).port, "API and UI use distinct ephemeral ports");
      console.log("[c1c] isolation", JSON.stringify({ database: disposableName, apiUrl, uiUrl }));
      const ownerAccount = await seedTrustedAccount(database, { name: "C1c Rename Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "C1c Rename Editor" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const editorCookie = await signInTrustedAccount(apiUrl, uiUrl, editorAccount);
      const undoKey = process.platform === "darwin" ? "Meta+z" : "Control+z";
      const redoKey = process.platform === "darwin" ? "Shift+Meta+z" : "Shift+Control+z";
      const storedTitleOf = async (artifactId: string): Promise<string> => {
        const rows = await database.pool.query<{ title: string }>(`select title from artifacts where id = $1`, [
          artifactId,
        ]);
        return rows.rows[0]?.title ?? "";
      };

      const linkedTitleId = nodeIdOf(1301);
      const linkedParagraphA = nodeIdOf(1302);
      const linkedParagraphB = nodeIdOf(1303);
      const linkedState = okState(
        rawState([
          heading(linkedTitleId, "Titulo A", 1, { titleLink: true }),
          paragraph(linkedParagraphA, "Cuerpo uno"),
          paragraph(linkedParagraphB, "Cuerpo dos"),
        ]),
      );
      const linkedId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state: linkedState,
        title: "Titulo A",
      });
      const ownerWrites: string[] = [];
      const editorWrites: string[] = [];
      const watchWrites = (page: Page, sink: string[]): void => {
        page.on("request", (request) => {
          if (request.method() === "PATCH" && request.url().includes(`/api/artifacts/${linkedId}/metadata`)) {
            sink.push(request.postData() ?? "");
          }
        });
      };
      const oa = await openEditor({ browser, origin: uiUrl, artifactId: linkedId, cookie: ownerCookie });
      const ob = await openEditor({ browser, origin: uiUrl, artifactId: linkedId, cookie: editorCookie });
      watchWrites(oa.page, ownerWrites);
      watchWrites(ob.page, editorWrites);
      try {
        await placeCaretAtEnd(ob.page, linkedParagraphB);
        await ob.page.keyboard.type(" editado por B");
        await waitParagraphs(oa.page, ["Cuerpo uno", "Cuerpo dos editado por B"], 20_000);
        await waitParagraphs(ob.page, ["Cuerpo uno", "Cuerpo dos editado por B"], 20_000);
        await waitSaved(oa.page, 20_000);
        await waitSaved(ob.page, 20_000);

        await oa.page.getByLabel("Document title").fill("Titulo B");
        await oa.page.keyboard.press("Enter");
        await waitHeadingText(oa.page, linkedTitleId, "Titulo B");
        await waitHeadingText(ob.page, linkedTitleId, "Titulo B");
        await waitHeaderTitle(oa.page, "Titulo B");
        await waitHeaderTitle(ob.page, "Titulo B");
        await waitStoredTitleValue(() => storedTitleOf(linkedId), "Titulo B");
        await waitSaved(oa.page, 20_000);
        await waitSaved(ob.page, 20_000);
        await oa.page.waitForTimeout(900);
        assert.equal(ownerWrites.length, 1, `one settled rename write: ${JSON.stringify(ownerWrites)}`);
        assert.equal(editorWrites.length, 0, "the remote session never writes the title");

        await oa.page.keyboard.press(undoKey);
        await waitHeadingText(oa.page, linkedTitleId, "Titulo A");
        await waitHeadingText(ob.page, linkedTitleId, "Titulo A");
        await waitHeaderTitle(oa.page, "Titulo A");
        await waitHeaderTitle(ob.page, "Titulo A");
        await waitStoredTitleValue(() => storedTitleOf(linkedId), "Titulo A");
        await waitSaved(oa.page, 20_000);
        await waitSaved(ob.page, 20_000);
        await waitParagraphs(oa.page, ["Cuerpo uno", "Cuerpo dos editado por B"], 20_000);
        await waitParagraphs(ob.page, ["Cuerpo uno", "Cuerpo dos editado por B"], 20_000);

        await oa.page.keyboard.press(redoKey);
        await waitHeadingText(oa.page, linkedTitleId, "Titulo B");
        await waitHeadingText(ob.page, linkedTitleId, "Titulo B");
        await waitHeaderTitle(oa.page, "Titulo B");
        await waitHeaderTitle(ob.page, "Titulo B");
        await waitStoredTitleValue(() => storedTitleOf(linkedId), "Titulo B");
        await waitSaved(oa.page, 20_000);
        await waitSaved(ob.page, 20_000);
        await waitParagraphs(oa.page, ["Cuerpo uno", "Cuerpo dos editado por B"], 20_000);

        await oa.page.reload({ waitUntil: "domcontentloaded" });
        await ob.page.reload({ waitUntil: "domcontentloaded" });
        await oa.page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        await ob.page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        await oa.page.waitForFunction(
          () =>
            document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
            document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
          null,
          { timeout: 20_000 },
        );
        await waitHeadingText(oa.page, linkedTitleId, "Titulo B");
        await waitHeadingText(ob.page, linkedTitleId, "Titulo B");
        await waitHeaderTitle(oa.page, "Titulo B");
        await waitHeaderTitle(ob.page, "Titulo B");
        await waitParagraphs(oa.page, ["Cuerpo uno", "Cuerpo dos editado por B"], 20_000);

        const secondOwner = await openEditor({ browser, origin: uiUrl, artifactId: linkedId, cookie: ownerCookie });
        try {
          await oa.page.getByLabel("Document title").fill("Titulo C");
          await oa.page.keyboard.press("Enter");
          await waitHeadingText(oa.page, linkedTitleId, "Titulo C");
          await waitHeadingText(ob.page, linkedTitleId, "Titulo C");
          await waitHeadingText(secondOwner.page, linkedTitleId, "Titulo C");
          await waitStoredTitleValue(() => storedTitleOf(linkedId), "Titulo C");
          await waitSaved(oa.page, 20_000);

          await secondOwner.page.getByLabel("Document title").fill("Titulo D");
          await secondOwner.page.keyboard.press("Enter");
          await waitHeadingText(secondOwner.page, linkedTitleId, "Titulo D");
          await waitHeadingText(oa.page, linkedTitleId, "Titulo D");
          await waitHeadingText(ob.page, linkedTitleId, "Titulo D");
          await waitHeaderTitle(oa.page, "Titulo D");
          await waitStoredTitleValue(() => storedTitleOf(linkedId), "Titulo D");
          await waitSaved(oa.page, 20_000);
          await waitSaved(secondOwner.page, 20_000);
          const writesBeforeUndo = ownerWrites.length;

          await oa.page.keyboard.press(undoKey);
          await oa.page.waitForTimeout(900);
          assert.equal(
            await oa.page.locator(`.doc-editor-content [data-node-id="${linkedTitleId}"]`).textContent(),
            "Titulo D",
            "undo does not roll back another session's concurrent rename",
          );
          await waitHeaderTitle(oa.page, "Titulo D");
          await waitHeaderTitle(secondOwner.page, "Titulo D");
          await waitStoredTitleValue(() => storedTitleOf(linkedId), "Titulo D");
          assert.equal(
            ownerWrites.length,
            writesBeforeUndo,
            `the skipped undo does not write metadata: ${JSON.stringify(ownerWrites)}`,
          );
          await waitParagraphs(oa.page, ["Cuerpo uno", "Cuerpo dos editado por B"], 20_000);
          await waitParagraphs(ob.page, ["Cuerpo uno", "Cuerpo dos editado por B"], 20_000);
        } finally {
          await secondOwner.context.close();
        }
      } finally {
        await oa.context.close();
        await ob.context.close();
      }

      const h1TitleId = nodeIdOf(1311);
      const h1BodyId = nodeIdOf(1312);
      const h1State = okState(
        rawState([heading(h1TitleId, "H1 A", 1, { titleLink: true }), paragraph(h1BodyId, "Cuerpo H1")]),
      );
      const h1Id = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state: h1State,
        title: "H1 A",
      });
      const h1Owner = await openEditor({ browser, origin: uiUrl, artifactId: h1Id, cookie: ownerCookie });
      const h1Editor = await openEditor({ browser, origin: uiUrl, artifactId: h1Id, cookie: editorCookie });
      try {
        await h1Owner.page.locator(`.doc-editor-content [data-node-id="${h1TitleId}"]`).click();
        await h1Owner.page.keyboard.press("End");
        await h1Owner.page.keyboard.type(" B");
        await waitHeadingText(h1Owner.page, h1TitleId, "H1 A B");
        await waitHeadingText(h1Editor.page, h1TitleId, "H1 A B");
        await waitHeaderTitle(h1Owner.page, "H1 A B");
        await waitHeaderTitle(h1Editor.page, "H1 A B");
        await waitStoredTitleValue(() => storedTitleOf(h1Id), "H1 A B");
        await waitSaved(h1Owner.page, 20_000);
        await h1Owner.page.waitForTimeout(900);

        await h1Owner.page.keyboard.press(undoKey);
        await waitHeadingText(h1Owner.page, h1TitleId, "H1 A");
        await waitHeadingText(h1Editor.page, h1TitleId, "H1 A");
        await waitHeaderTitle(h1Owner.page, "H1 A");
        await waitHeaderTitle(h1Editor.page, "H1 A");
        await waitStoredTitleValue(() => storedTitleOf(h1Id), "H1 A");
        await waitSaved(h1Owner.page, 20_000);

        await h1Owner.page.keyboard.press(redoKey);
        await waitHeadingText(h1Owner.page, h1TitleId, "H1 A B");
        await waitHeadingText(h1Editor.page, h1TitleId, "H1 A B");
        await waitHeaderTitle(h1Owner.page, "H1 A B");
        await waitHeaderTitle(h1Editor.page, "H1 A B");
        await waitStoredTitleValue(() => storedTitleOf(h1Id), "H1 A B");
        await h1Owner.page.reload({ waitUntil: "domcontentloaded" });
        await h1Owner.page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        await waitHeadingText(h1Owner.page, h1TitleId, "H1 A B");
        await waitHeaderTitle(h1Owner.page, "H1 A B");
      } finally {
        await h1Owner.context.close();
        await h1Editor.context.close();
      }

      const independentTitleId = nodeIdOf(1321);
      const independentBodyId = nodeIdOf(1322);
      const independentState = okState(
        rawState([
          heading(independentTitleId, "Independiente", 1),
          paragraph(independentBodyId, "Cuerpo independiente"),
        ]),
      );
      const independentId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        state: independentState,
        title: "Nombre propio",
      });
      const independent = await openEditor({
        browser,
        origin: uiUrl,
        artifactId: independentId,
        cookie: ownerCookie,
      });
      try {
        await independent.page.getByLabel("Document title").fill("Nombre nuevo");
        await independent.page.keyboard.press("Enter");
        await waitHeaderTitle(independent.page, "Nombre nuevo");
        await waitStoredTitleValue(() => storedTitleOf(independentId), "Nombre nuevo");
        await waitHeadingText(independent.page, independentTitleId, "Independiente");
        await independent.page.keyboard.press(undoKey);
        await independent.page.waitForTimeout(300);
        assert.equal(
          await independent.page.locator(`.doc-editor-content [data-node-id="${independentTitleId}"]`).textContent(),
          "Independiente",
          "undo never rewrites an independent heading",
        );
        await waitHeaderTitle(independent.page, "Nombre nuevo");
        await waitHeadingText(independent.page, independentTitleId, "Independiente");
        await independent.page.locator(`.doc-editor-content [data-node-id="${independentTitleId}"]`).click();
        await independent.page.keyboard.press("End");
        await independent.page.keyboard.type(" propio");
        await waitHeadingText(independent.page, independentTitleId, "Independiente propio");
        await independent.page.waitForTimeout(900);
        await waitHeaderTitle(independent.page, "Nombre nuevo");
        await waitStoredTitleValue(() => storedTitleOf(independentId), "Nombre nuevo");
        await independent.page.keyboard.press(undoKey);
        await waitHeadingText(independent.page, independentTitleId, "Independiente");
        await waitHeaderTitle(independent.page, "Nombre nuevo");
        await independent.page.keyboard.press(redoKey);
        await waitHeadingText(independent.page, independentTitleId, "Independiente propio");
        await waitHeaderTitle(independent.page, "Nombre nuevo");
        await waitStoredTitleValue(() => storedTitleOf(independentId), "Nombre nuevo");
        await independent.page.reload({ waitUntil: "domcontentloaded" });
        await independent.page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        await waitHeadingText(independent.page, independentTitleId, "Independiente propio");
        await waitHeaderTitle(independent.page, "Nombre nuevo");
      } finally {
        await independent.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "D2 immediate MCP delivery after undo, save and closed editor reconciles the reservation without a session read",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "D2 Immediate Owner" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const mcpToken = await earnToken({
        baseUrl: apiUrl,
        origin: uiUrl,
        cookie: ownerCookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: uiUrl }),
      });
      const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
        title: "Inmediata",
        kind: "doc",
        outline: [{ label: "Resumen" }, { label: "Alcance" }],
        idempotencyKey: `immediate-start-${randomUUID()}`,
      });
      const artifactId = String(started.artifactId);
      const sessionId = String(started.sessionId);
      const reservations = started.reservations as { id: string; label: string; guard?: string }[];
      const resumen = reservations[0];
      const alcance = reservations[1];
      assert.ok(resumen !== undefined && alcance !== undefined);
      const owner = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: ownerCookie,
        blockGenerationStream: true,
      });
      const page = owner.page;
      const generationRequests: string[] = [];
      page.on("request", (request) => {
        if (request.url().includes(`/api/artifacts/${artifactId}/generation`)) generationRequests.push(request.url());
      });
      await waitReservationPendingBadge(page, resumen.id, "Resumen");
      const resumenCenter = await reservationBadgeCenter(page, resumen.id);
      await page.mouse.click(resumenCenter.x, resumenCenter.y);
      await page.keyboard.type("Humano");
      await waitDraftBlockText(database, artifactId, resumen.id, "Humano");
      await waitSaved(page, 20_000);
      await waitLiveReservationState(apiUrl, ownerCookie, artifactId, resumen.id, "withdrawn");
      const requestsBeforeUndo = generationRequests.length;
      await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
      await waitReservationPendingBadge(page, resumen.id, "Resumen");
      const restored = await waitDraftBlockText(database, artifactId, resumen.id, "[!pending] Resumen");
      await waitSaved(page, 20_000);
      assert.equal(
        generationRequests.length,
        requestsBeforeUndo,
        "no generation session read happens between undo save and delivery",
      );
      const baseSeq = restored.seq;
      await owner.context.close();
      const deliveryKey = `immediate-delivery-${randomUUID()}`;
      const ops = [{ op: "replace_markdown", node: { nodeId: resumen.id }, markdown: "Entrega inmediata MCP.\n" }];
      const applied = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId,
        baseSeq,
        idempotencyKey: deliveryKey,
        ops,
        generation: { sessionId },
      });
      assert.equal(applied.error, undefined, JSON.stringify(applied));
      assert.equal(applied.replayed, false);
      const appliedGeneration = applied.generation as {
        progressSeq: number;
        reservations: { id: string; label?: string; state: string; guard?: string }[];
        remaining: string[];
      };
      const appliedRow = appliedGeneration.reservations.find((entry) => entry.id === resumen.id);
      assert.equal(appliedRow?.state, "completed");
      assert.equal(appliedRow?.label, "Resumen");
      if (resumen.guard !== undefined) assert.equal(appliedRow?.guard, resumen.guard);
      assert.deepEqual(appliedGeneration.remaining, [alcance.id]);
      const draft = await waitDraftBlockText(database, artifactId, resumen.id, "Entrega inmediata MCP.");
      assert.equal(draft.seq, baseSeq + 1);
      assert.equal(draftBlockTextOf(draft.state, alcance.id), "[!pending] Alcance");
      const replay = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId,
        baseSeq,
        idempotencyKey: deliveryKey,
        ops,
        generation: { sessionId },
      });
      assert.equal(replay.error, undefined, JSON.stringify(replay));
      assert.equal(replay.replayed, true);
      assert.equal((replay.generation as { progressSeq: number }).progressSeq, appliedGeneration.progressSeq);
      const afterReplay = await draftState(database, artifactId);
      assert.equal(afterReplay.seq, draft.seq);
      assert.equal(draftBlockTextOf(afterReplay.state, resumen.id), "Entrega inmediata MCP.");
      const live = await waitLiveReservationState(apiUrl, ownerCookie, artifactId, resumen.id, "completed");
      assert.equal(live.reservations?.find((entry) => entry.id === resumen.id)?.state, "completed");
      const repeated = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId,
        baseSeq: draft.seq,
        idempotencyKey: `immediate-repeated-${randomUUID()}`,
        ops: [{ op: "replace_markdown", node: { nodeId: resumen.id }, markdown: "Otra entrega.\n" }],
        generation: { sessionId },
      });
      assert.notEqual(repeated.error, undefined);
      assert.equal(JSON.stringify(repeated).includes("already_delivered"), true);
      const finalDraft = await draftState(database, artifactId);
      assert.equal(finalDraft.seq, draft.seq);
      assert.equal(draftBlockTextOf(finalDraft.state, resumen.id), "Entrega inmediata MCP.");
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "C1e combined rename and reservation undo keeps remote MCP delivery, immediate post-close delivery and library reopen permission checks",
  { skip: SKIP_BROWSER, timeout: 300_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const databaseNameRow = await database.pool.query<{ name: string }>(`select current_database() as name`);
      const disposableName = databaseNameRow.rows[0]?.name ?? "";
      assert.match(disposableName, /^artiflow_c1a_browser_[0-9a-f]+$/, "browser harness owns a disposable database");
      assert.notEqual(new URL(apiUrl).port, "8787", "browser test does not use the shared API port");
      assert.notEqual(new URL(uiUrl).port, "5173", "browser test does not use the shared UI port");
      assert.notEqual(new URL(apiUrl).port, new URL(uiUrl).port, "API and UI use distinct ephemeral ports");
      console.log("[c1e] isolation", JSON.stringify({ database: disposableName, apiUrl, uiUrl }));
      const ownerAccount = await seedTrustedAccount(database, { name: "C1e Combined Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "C1e Combined Editor" });
      const readerAccount = await seedTrustedAccount(database, { name: "C1e Combined Reader" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const editorCookie = await signInTrustedAccount(apiUrl, uiUrl, editorAccount);
      const readerCookie = await signInTrustedAccount(apiUrl, uiUrl, readerAccount);
      const mcpToken = await earnToken({
        baseUrl: apiUrl,
        origin: uiUrl,
        cookie: ownerCookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: uiUrl }),
      });
      const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
        title: "Propuesta inicial",
        kind: "doc",
        outline: [{ label: "Resumen" }, { label: "Alcance" }, { label: "Cierre" }],
        idempotencyKey: `combined-start-${randomUUID()}`,
      });
      const artifactId = String(started.artifactId);
      const sessionId = String(started.sessionId);
      const reservations = started.reservations as { id: string; label: string; guard?: string }[];
      const resumen = reservations[0];
      const alcance = reservations[1];
      const cierre = reservations[2];
      assert.ok(resumen !== undefined && alcance !== undefined && cierre !== undefined);
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'editor'), ($1, $4, $3, 'reader')`,
        [artifactId, editorAccount.userId, ownerAccount.userId, readerAccount.userId],
      );
      const storedTitleOf = async (): Promise<string> => {
        const rows = await database.pool.query<{ title: string }>(`select title from artifacts where id = $1`, [
          artifactId,
        ]);
        return rows.rows[0]?.title ?? "";
      };
      const undoKey = process.platform === "darwin" ? "Meta+z" : "Control+z";
      const redoKey = process.platform === "darwin" ? "Shift+Meta+z" : "Shift+Control+z";
      const owner = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: ownerCookie,
        blockGenerationStream: true,
      });
      const page = owner.page;
      const generationRequests: string[] = [];
      page.on("request", (request) => {
        if (request.url().includes(`/api/artifacts/${artifactId}/generation`)) generationRequests.push(request.url());
      });
      try {
        await waitReservationPendingBadge(page, resumen.id, "Resumen");
        await waitReservationPendingBadge(page, alcance.id, "Alcance");
        await waitReservationPendingBadge(page, cierre.id, "Cierre");
        const titleInput = page.locator('input[aria-label="Document title"]');
        const resumenCenter = await reservationBadgeCenter(page, resumen.id);
        await page.mouse.click(resumenCenter.x, resumenCenter.y);
        await page.keyboard.type("Edicion humana");
        await waitDraftBlockText(database, artifactId, resumen.id, "Edicion humana");
        await waitSaved(page, 20_000);
        await waitLiveReservationState(apiUrl, ownerCookie, artifactId, resumen.id, "withdrawn");

        const h1Id = await page.locator(".doc-editor-content h1").first().getAttribute("data-node-id");
        assert.ok(h1Id !== null && h1Id.length > 0);
        await titleInput.fill("Propuesta renombrada");
        await page.keyboard.press("Enter");
        await waitHeadingText(page, h1Id, "Propuesta renombrada");
        await waitHeaderTitle(page, "Propuesta renombrada");
        await waitStoredTitleValue(storedTitleOf, "Propuesta renombrada");
        await waitSaved(page, 20_000);

        const alcanceCenter = await reservationBadgeCenter(page, alcance.id);
        await page.mouse.click(alcanceCenter.x, alcanceCenter.y);
        await page.keyboard.type("Alcance humano");
        await waitDraftBlockText(database, artifactId, alcance.id, "Alcance humano");
        await waitSaved(page, 20_000);
        await waitLiveReservationState(apiUrl, ownerCookie, artifactId, alcance.id, "withdrawn");

        const remoteBaseSeq = (await draftState(database, artifactId)).seq;
        const remoteDelivery = await callMcp(apiUrl, mcpToken, "document_apply", {
          artifactId,
          baseSeq: remoteBaseSeq,
          idempotencyKey: `combined-remote-${randomUUID()}`,
          ops: [{ op: "replace_markdown", node: { nodeId: cierre.id }, markdown: "Entrega remota MCP.\n" }],
          generation: { sessionId },
        });
        assert.equal(remoteDelivery.error, undefined, JSON.stringify(remoteDelivery));
        await page.waitForFunction(
          (id) =>
            document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Entrega remota MCP.",
          cierre.id,
          { timeout: 20_000 },
        );
        await waitDraftBlockText(database, artifactId, cierre.id, "Entrega remota MCP.");
        await waitSaved(page, 20_000);
        const requestsBeforeLocalUndo = generationRequests.length;

        await page.keyboard.press(undoKey);
        await waitReservationPendingBadge(page, alcance.id, "Alcance");
        await waitDraftBlockText(database, artifactId, alcance.id, "[!pending] Alcance");
        await waitSaved(page, 20_000);
        assert.equal(
          await page.locator(`.doc-editor-content [data-node-id="${cierre.id}"]`).textContent(),
          "Entrega remota MCP.",
          "undo of the reservation edit keeps the remote delivery",
        );
        assert.equal(
          await page.locator(`.doc-editor-content [data-node-id="${resumen.id}"]`).textContent(),
          "Edicion humana",
          "undo of one reservation keeps the other human edit",
        );
        await waitHeaderTitle(page, "Propuesta renombrada");
        await waitHeadingText(page, h1Id, "Propuesta renombrada");

        await page.keyboard.press(undoKey);
        await waitHeadingText(page, h1Id, "Propuesta inicial");
        await waitHeaderTitle(page, "Propuesta inicial");
        await waitStoredTitleValue(storedTitleOf, "Propuesta inicial");
        await waitSaved(page, 20_000);
        await waitDraftBlockText(database, artifactId, cierre.id, "Entrega remota MCP.");
        assert.equal(
          await page
            .locator(`.doc-editor-content [data-node-id="${alcance.id}"]`)
            .getAttribute("data-reservation-state"),
          "pending",
          "the reservation undo entry stays separate from the rename undo",
        );

        await page.keyboard.press(redoKey);
        await waitHeadingText(page, h1Id, "Propuesta renombrada");
        await waitHeaderTitle(page, "Propuesta renombrada");
        await waitStoredTitleValue(storedTitleOf, "Propuesta renombrada");
        await waitSaved(page, 20_000);
        await waitDraftBlockText(database, artifactId, cierre.id, "Entrega remota MCP.");
        assert.equal(
          await page
            .locator(`.doc-editor-content [data-node-id="${alcance.id}"]`)
            .getAttribute("data-reservation-state"),
          "pending",
        );
        assert.equal(
          generationRequests.length,
          requestsBeforeLocalUndo,
          "no generation session read happens between undo, rename redo and immediate delivery",
        );
        const immediateBaseSeq = (await draftState(database, artifactId)).seq;
        await owner.context.close();

        const immediateDelivery = await callMcp(apiUrl, mcpToken, "document_apply", {
          artifactId,
          baseSeq: immediateBaseSeq,
          idempotencyKey: `combined-immediate-${randomUUID()}`,
          ops: [{ op: "replace_markdown", node: { nodeId: alcance.id }, markdown: "Entrega inmediata MCP.\n" }],
          generation: { sessionId },
        });
        assert.equal(immediateDelivery.error, undefined, JSON.stringify(immediateDelivery));
        const immediateGeneration = immediateDelivery.generation as {
          reservations: { id: string; state: string }[];
          remaining: string[];
        };
        assert.equal(immediateGeneration.reservations.find((entry) => entry.id === alcance.id)?.state, "completed");
        assert.equal(immediateGeneration.reservations.find((entry) => entry.id === cierre.id)?.state, "completed");
        assert.equal(immediateGeneration.reservations.find((entry) => entry.id === resumen.id)?.state, "withdrawn");
        assert.deepEqual(immediateGeneration.remaining, []);
        const finalDraft = await waitDraftBlockText(database, artifactId, alcance.id, "Entrega inmediata MCP.");
        assert.equal(draftBlockTextOf(finalDraft.state, resumen.id), "Edicion humana");
        assert.equal(draftBlockTextOf(finalDraft.state, cierre.id), "Entrega remota MCP.");
        assert.equal(await storedTitleOf(), "Propuesta renombrada");

        const openFromLibrary = async (
          cookie: string,
          viaMenu: boolean,
        ): Promise<{ context: BrowserContext; page: Page }> => {
          const session = await openLibrarySession({
            browser,
            origin: uiUrl,
            cookie,
            minimumRows: 1,
            viewport: { width: 1200, height: 800 },
          });
          const libraryPage = session.page;
          if (viaMenu) {
            await libraryPage.getByRole("button", { name: "More actions for Propuesta renombrada" }).click();
            await libraryPage.getByRole("menuitem", { name: "Open" }).click();
          } else {
            await libraryPage.getByRole("row").filter({ hasText: "Propuesta renombrada" }).first().click();
          }
          await libraryPage.waitForURL((url) => url.pathname === `/edit/${artifactId}`, { timeout: 20_000 });
          await libraryPage.waitForSelector(".doc-editor-content", { timeout: 20_000 });
          for (const [id, expected] of [
            [resumen.id, "Edicion humana"],
            [alcance.id, "Entrega inmediata MCP."],
            [cierre.id, "Entrega remota MCP."],
          ] as const) {
            await libraryPage.waitForFunction(
              ({ nodeId, text }) =>
                document.querySelector(`.doc-editor-content [data-node-id="${nodeId}"]`)?.textContent === text,
              { nodeId: id, text: expected },
              { timeout: 20_000 },
            );
          }
          return session;
        };

        const ownerLibrary = await openFromLibrary(ownerCookie, true);
        try {
          await ownerLibrary.page.waitForFunction(
            () =>
              document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
              document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
            null,
            { timeout: 20_000 },
          );
          await waitHeaderTitle(ownerLibrary.page, "Propuesta renombrada");
          await waitHeadingText(ownerLibrary.page, h1Id, "Propuesta renombrada");
          assert.equal(await ownerLibrary.page.getByLabel("Document title").isEditable(), true);
          assert.equal(
            (await ownerLibrary.page.locator(".doc-editor-content").innerText()).includes("[!pending]"),
            false,
          );
        } finally {
          await ownerLibrary.context.close();
        }

        const editorLibrary = await openFromLibrary(editorCookie, false);
        try {
          await waitHeaderTitle(editorLibrary.page, "Propuesta renombrada");
          await waitHeadingText(editorLibrary.page, h1Id, "Propuesta renombrada");
          assert.equal(
            await editorLibrary.page.getByLabel("Document title").isEditable(),
            false,
            "editor sees title but cannot rename",
          );
          const editorContent = await editorLibrary.page.evaluate(() =>
            document.querySelector(".doc-editor-content")?.getAttribute("contenteditable"),
          );
          assert.notEqual(editorContent, "false", "editor content remains editable");
        } finally {
          await editorLibrary.context.close();
        }

        const readerLibrary = await openFromLibrary(readerCookie, false);
        try {
          await waitHeaderTitle(readerLibrary.page, "Propuesta renombrada");
          await waitHeadingText(readerLibrary.page, h1Id, "Propuesta renombrada");
          assert.equal(await readerLibrary.page.getByLabel("Document title").count(), 0, "reader has no title input");
          const readerState = await readerLibrary.page.evaluate(() => {
            const content = document.querySelector(".doc-editor-content");
            return {
              ariaReadOnly: content?.getAttribute("aria-readonly") ?? null,
              editable: content?.getAttribute("contenteditable") ?? null,
            };
          });
          assert.equal(readerState.ariaReadOnly, "true", "reader content is exposed as read-only");
          assert.notEqual(readerState.editable, "true", "reader content is not editable");
        } finally {
          await readerLibrary.context.close();
        }
      } finally {
        if (browser.isConnected()) await owner.context.close().catch(() => undefined);
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "C1f immediate redo after MCP delivery never overwrites the delivered reservation and preserves independent history",
  { skip: SKIP_BROWSER, timeout: 300_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const databaseNameRow = await database.pool.query<{ name: string }>(`select current_database() as name`);
      const disposableName = databaseNameRow.rows[0]?.name ?? "";
      assert.match(disposableName, /^artiflow_c1a_browser_[0-9a-f]+$/, "browser harness owns a disposable database");
      assert.notEqual(new URL(apiUrl).port, "8787", "browser test does not use the shared API port");
      assert.notEqual(new URL(uiUrl).port, "5173", "browser test does not use the shared UI port");
      assert.notEqual(new URL(apiUrl).port, new URL(uiUrl).port, "API and UI use distinct ephemeral ports");
      console.log("[c1f] isolation", JSON.stringify({ database: disposableName, apiUrl, uiUrl }));
      const ownerAccount = await seedTrustedAccount(database, { name: "C1f Redo Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "C1f Redo Editor" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const editorCookie = await signInTrustedAccount(apiUrl, uiUrl, editorAccount);
      const mcpToken = await earnToken({
        baseUrl: apiUrl,
        origin: uiUrl,
        cookie: ownerCookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: uiUrl }),
      });
      const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
        title: "Carrera",
        kind: "doc",
        outline: [{ label: "Resumen" }, { label: "Alcance" }, { label: "Cierre" }],
        idempotencyKey: `redo-race-start-${randomUUID()}`,
      });
      const artifactId = String(started.artifactId);
      const sessionId = String(started.sessionId);
      const reservations = started.reservations as { id: string; label: string }[];
      const resumen = reservations[0];
      const alcance = reservations[1];
      const cierre = reservations[2];
      assert.ok(resumen !== undefined && alcance !== undefined && cierre !== undefined);
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'editor')`,
        [artifactId, editorAccount.userId, ownerAccount.userId],
      );
      const undoKey = process.platform === "darwin" ? "Meta+z" : "Control+z";
      const redoKey = process.platform === "darwin" ? "Shift+Meta+z" : "Shift+Control+z";
      const owner = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: ownerCookie,
        blockGenerationStream: true,
      });
      const second = await openEditor({ browser, origin: uiUrl, artifactId, cookie: editorCookie });
      const page = owner.page;
      const secondPage = second.page;
      try {
        await page.route("**/generation/**", (route) => route.abort());
        await waitReservationPendingBadge(page, resumen.id, "Resumen");
        await waitReservationPendingBadge(page, alcance.id, "Alcance");
        await waitReservationPendingBadge(page, cierre.id, "Cierre");
        await waitReservationPendingBadge(secondPage, resumen.id, "Resumen");
        const resumenCenter = await reservationBadgeCenter(page, resumen.id);
        await page.mouse.click(resumenCenter.x, resumenCenter.y);
        await page.keyboard.type("Humano A");
        await waitDraftBlockText(database, artifactId, resumen.id, "Humano A");
        await waitSaved(page, 20_000);
        const alcanceCenter = await reservationBadgeCenter(page, alcance.id);
        await page.mouse.click(alcanceCenter.x, alcanceCenter.y);
        await page.keyboard.type("Humano B");
        await waitDraftBlockText(database, artifactId, alcance.id, "Humano B");
        await waitSaved(page, 20_000);

        await page.keyboard.press(undoKey);
        await waitReservationPendingBadge(page, alcance.id, "Alcance");
        await waitDraftBlockText(database, artifactId, alcance.id, "[!pending] Alcance");
        await waitSaved(page, 20_000);
        await page.keyboard.press(undoKey);
        await waitReservationPendingBadge(page, resumen.id, "Resumen");
        const restored = await waitDraftBlockText(database, artifactId, resumen.id, "[!pending] Resumen");
        await waitSaved(page, 20_000);
        assert.equal(draftBlockTextOf(restored.state, alcance.id), "[!pending] Alcance");
        await waitReservationPendingBadge(secondPage, alcance.id, "Alcance");

        const delivery = await callMcp(apiUrl, mcpToken, "document_apply", {
          artifactId,
          baseSeq: restored.seq,
          idempotencyKey: `redo-race-delivery-${randomUUID()}`,
          ops: [{ op: "replace_markdown", node: { nodeId: resumen.id }, markdown: "Entrega agente MCP.\n" }],
          generation: { sessionId },
        });
        assert.equal(delivery.error, undefined, JSON.stringify(delivery));
        await page.waitForFunction(
          (id) =>
            document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Entrega agente MCP.",
          resumen.id,
          { timeout: 20_000 },
        );
        await page.keyboard.press(redoKey);
        await page.waitForFunction(
          () => {
            const notice = document.querySelector(".doc-notice")?.textContent ?? "";
            const text = document.querySelector(".doc-editor-content p[data-node-id]")?.textContent ?? "";
            return notice.includes("changed in another session") || text === "Humano A";
          },
          null,
          { timeout: 5_000 },
        );
        assert.equal(
          await page.locator(`.doc-editor-content [data-node-id="${resumen.id}"]`).textContent(),
          "Entrega agente MCP.",
          "immediate redo never replaces the delivered reservation",
        );
        const noticeText = await page.locator(".doc-notice").textContent();
        assert.equal(
          noticeText?.includes("changed in another session"),
          true,
          `the skipped redo is not silent: ${JSON.stringify(noticeText)}`,
        );
        await waitDraftBlockText(database, artifactId, resumen.id, "Entrega agente MCP.");
        await secondPage.waitForFunction(
          (id) =>
            document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Entrega agente MCP.",
          resumen.id,
          { timeout: 20_000 },
        );

        await page.keyboard.press(redoKey);
        await page.waitForFunction(
          (id) => document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Humano B",
          alcance.id,
          { timeout: 20_000 },
        );
        const afterHistoryRedo = await waitDraftBlockText(database, artifactId, alcance.id, "Humano B");
        assert.equal(draftBlockTextOf(afterHistoryRedo.state, resumen.id), "Entrega agente MCP.");
        await secondPage.waitForFunction(
          ({ resumenId, alcanceId }) =>
            document.querySelector(`.doc-editor-content [data-node-id="${resumenId}"]`)?.textContent ===
              "Entrega agente MCP." &&
            document.querySelector(`.doc-editor-content [data-node-id="${alcanceId}"]`)?.textContent === "Humano B",
          { resumenId: resumen.id, alcanceId: alcance.id },
          { timeout: 20_000 },
        );

        const cierreCenter = await reservationBadgeCenter(page, cierre.id);
        await page.mouse.click(cierreCenter.x, cierreCenter.y);
        await page.keyboard.type("Humano C");
        await waitDraftBlockText(database, artifactId, cierre.id, "Humano C");
        await waitSaved(page, 20_000);
        await page.keyboard.press(undoKey);
        await waitReservationPendingBadge(page, cierre.id, "Cierre");
        await waitDraftBlockText(database, artifactId, cierre.id, "[!pending] Cierre");
        await waitSaved(page, 20_000);
        await page.keyboard.press(redoKey);
        await page.waitForFunction(
          (id) => document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Humano C",
          cierre.id,
          { timeout: 20_000 },
        );
        const finalDraft = await waitDraftBlockText(database, artifactId, cierre.id, "Humano C");
        assert.equal(draftBlockTextOf(finalDraft.state, resumen.id), "Entrega agente MCP.");
        assert.equal(draftBlockTextOf(finalDraft.state, alcance.id), "Humano B");
        assert.equal(JSON.stringify(finalDraft.state).includes("[!pending]"), false);

        await page.reload({ waitUntil: "domcontentloaded" });
        await secondPage.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        await secondPage.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        for (const current of [page, secondPage]) {
          await current.waitForFunction(
            ({ resumenId, alcanceId, cierreId }) =>
              document.querySelector(`.doc-editor-content [data-node-id="${resumenId}"]`)?.textContent ===
                "Entrega agente MCP." &&
              document.querySelector(`.doc-editor-content [data-node-id="${alcanceId}"]`)?.textContent === "Humano B" &&
              document.querySelector(`.doc-editor-content [data-node-id="${cierreId}"]`)?.textContent === "Humano C",
            { resumenId: resumen.id, alcanceId: alcance.id, cierreId: cierre.id },
            { timeout: 20_000 },
          );
          const inner = await current.locator(".doc-editor-content").innerText();
          assert.equal(inner.includes("[!pending]"), false);
        }
      } finally {
        await owner.context.close();
        await second.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

type PublicParagraphSnapshot = {
  paragraphTexts: string[];
  text: string;
};

const readPublicParagraphSnapshot = async (apiUrl: string, token: string): Promise<PublicParagraphSnapshot> => {
  const response = await fetch(`${apiUrl}/api/share/${token}/generation`, {
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    shareable?: { text?: string; doc?: { content?: { content?: { type?: string; text?: string }[] }[] } };
  };
  const content = body.shareable?.doc?.content ?? [];
  return {
    paragraphTexts: content.map((node) =>
      (node.content ?? []).map((child) => (child.type === "text" ? (child.text ?? "") : "")).join(""),
    ),
    text: body.shareable?.text ?? "",
  };
};

const waitPublicParagraphs = async (
  apiUrl: string,
  token: string,
  expected: readonly string[],
  label: string,
  timeout = 20_000,
): Promise<PublicParagraphSnapshot> => {
  const deadline = Date.now() + timeout;
  let last: PublicParagraphSnapshot | null = null;
  while (Date.now() < deadline) {
    last = await readPublicParagraphSnapshot(apiUrl, token);
    if (JSON.stringify(last.paragraphTexts) === JSON.stringify(expected)) return last;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${label}: public paragraphs ${JSON.stringify(last?.paragraphTexts)} != ${JSON.stringify(expected)}`);
};

const caretOffsetIn = (page: Page, nodeId: string): Promise<number | null> =>
  page.evaluate((id) => {
    const element = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
    const selection = window.getSelection();
    if (element === null || selection === null || selection.anchorNode === null) return null;
    if (!selection.isCollapsed || !element.contains(selection.anchorNode)) return null;
    const range = document.createRange();
    range.selectNodeContents(element);
    range.setEnd(selection.anchorNode, selection.anchorOffset);
    return range.toString().length;
  }, nodeId);

const placeCaretAt = async (
  page: Page,
  nodeId: string,
  position: { kind: "start" } | { kind: "end" } | { kind: "middle"; offset: number },
): Promise<void> => {
  const locator = page.locator(`.doc-editor-content [data-node-id="${nodeId}"]`).first();
  await locator.scrollIntoViewIfNeeded();
  const text = (await locator.textContent()) ?? "";
  const targetOffset = position.kind === "start" ? 0 : position.kind === "end" ? text.length : position.offset;
  await page.locator(".doc-editor-content").focus();
  await page.evaluate(
    ({ id, offset }) => {
      const element = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
      if (element === null) throw new Error(`paragraph ${id} not found`);
      let remaining = offset;
      let targetNode: BrowserElement | null = null;
      let targetNodeOffset = offset;
      const find = (node: BrowserElement): boolean => {
        if (node.nodeType === 3) {
          const length = (node.textContent ?? "").length;
          if (remaining <= length) {
            targetNode = node;
            targetNodeOffset = remaining;
            return true;
          }
          remaining -= length;
          return false;
        }
        for (let index = 0; index < node.childNodes.length; index += 1) {
          const child = node.childNodes[index];
          if (child !== undefined && find(child)) return true;
        }
        return false;
      };
      const found = find(element);
      const range = document.createRange();
      if (!found || targetNode === null) {
        range.selectNodeContents(element);
        range.collapse(false);
      } else {
        range.setStart(targetNode, targetNodeOffset);
        range.collapse(true);
      }
      const selection = window.getSelection();
      if (selection === null) throw new Error("no document selection");
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    },
    { id: nodeId, offset: targetOffset },
  );
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            resolve();
          });
        });
      }),
  );
  assert.equal(await caretOffsetIn(page, nodeId), targetOffset, `caret in paragraph ${nodeId} at ${targetOffset}`);
};

test(
  "E2a Enter at the start, middle and end of a delivered paragraph keeps both parts and the private note on desktop and touch, across undo, redo, reload, join and close",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    const undoKey = process.platform === "darwin" ? "Meta+z" : "Control+z";
    const redoKey = process.platform === "darwin" ? "Meta+Shift+z" : "Control+Shift+z";
    try {
      const { apiUrl, uiUrl, database } = harness;
      for (const viewport of [
        { name: "desktop", width: 1440, height: 900, touch: false },
        { name: "mobile", width: 390, height: 844, touch: true },
      ] as const) {
        const ownerAccount = await seedTrustedAccount(database, { name: `E2a Split Owner ${viewport.name}` });
        const readerAccount = await seedTrustedAccount(database, { name: `E2a Split Reader ${viewport.name}` });
        const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
        const readerCookie = await signInTrustedAccount(apiUrl, uiUrl, readerAccount);
        const mcpToken = await earnToken({
          baseUrl: apiUrl,
          origin: uiUrl,
          cookie: ownerCookie,
          scope: "artifacts:read artifacts:write",
          resource: publicResource({ publicOrigin: uiUrl }),
        });
        const title = `E2a split ${viewport.name}`;
        const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
          title,
          kind: "doc",
          outline: [{ label: "Entregada" }, { label: "Nota humana" }],
          idempotencyKey: `e2a-split-start-${viewport.name}-${randomUUID()}`,
        });
        const artifactId = String(started.artifactId);
        const sessionId = String(started.sessionId);
        const reservations = started.reservations as { id: string; label: string }[];
        const deliveredId = reservations[0]!.id;
        const noteId = reservations[1]!.id;
        await callMcp(apiUrl, mcpToken, "document_apply", {
          artifactId,
          baseSeq: 0,
          idempotencyKey: `e2a-split-deliver-${viewport.name}-${randomUUID()}`,
          ops: [{ op: "replace_markdown", node: { nodeId: deliveredId }, markdown: "Primera mitad segunda mitad\n" }],
          generation: { sessionId },
        });
        const revisionRow = await database.pool.query<{ currentRevisionId: string }>(
          `select "currentRevisionId" from "artifacts" where "id" = $1`,
          [artifactId],
        );
        const initialRevisionId = revisionRow.rows[0]?.currentRevisionId;
        assert.ok(initialRevisionId);
        const createLink = async (body: Record<string, unknown> = {}): Promise<{ token: string }> => {
          const response = await fetch(`${apiUrl}/api/artifacts/${artifactId}/links`, {
            method: "POST",
            headers: { "content-type": "application/json", origin: uiUrl, cookie: ownerCookie },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(10_000),
          });
          assert.equal(response.status, 201);
          return (await response.json()) as { token: string };
        };
        const liveLink = await createLink();
        const pinnedLink = await createLink({ pinnedRevisionId: initialRevisionId });
        await database.pool.query(
          `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", role) values ($1, $2, $3, 'reader')`,
          [artifactId, readerAccount.userId, ownerAccount.userId],
        );

        const editor = await openEditor({
          browser,
          origin: uiUrl,
          artifactId,
          cookie: ownerCookie,
          ...(viewport.touch ? { touch: true } : {}),
          viewport: { width: viewport.width, height: viewport.height },
        });
        const page = editor.page;
        let mainParagraphId = deliveredId;
        try {
          await waitReservationPendingBadge(page, noteId, "Nota humana");
          const noteCenter = await reservationBadgeCenter(page, noteId);
          if (viewport.touch) await page.touchscreen.tap(noteCenter.x, noteCenter.y);
          else await page.mouse.click(noteCenter.x, noteCenter.y);
          await page.keyboard.type("NOTA PRIVADA MISMO DOC");
          await waitDraftBlockText(database, artifactId, noteId, "NOTA PRIVADA MISMO DOC");
          await waitSaved(page, 20_000);

          const assertNoPrivateNote = async (label: string, expected: readonly string[]): Promise<void> => {
            const publicSnapshot = await waitPublicParagraphs(apiUrl, liveLink.token, expected, label);
            assert.equal(publicSnapshot.text.includes("NOTA PRIVADA MISMO DOC"), false, `${label}: snapshot note`);
            const pageResponse = await fetch(`${apiUrl}/share/${liveLink.token}`, {
              signal: AbortSignal.timeout(10_000),
            });
            assert.equal(pageResponse.status, 200);
            const pageText = await pageResponse.text();
            assert.equal(pageText.includes("NOTA PRIVADA MISMO DOC"), false, `${label}: page note`);
          };

          await assertNoPrivateNote(`${viewport.name} delivered`, [title, "Primera mitad segunda mitad"]);

          await placeCaretAt(page, deliveredId, { kind: "middle", offset: 7 });
          await page.keyboard.press("Enter");
          await waitParagraphs(page, ["Primera", " mitad segunda mitad"], 20_000);
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} middle split`, [title, "Primera", " mitad segunda mitad"]);
          await page.keyboard.press(undoKey);
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} keyboard undo split`, [title, "Primera mitad segunda mitad"]);
          await page.keyboard.press(redoKey);
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} keyboard redo split`, [title, "Primera", " mitad segunda mitad"]);

          const readerResponse = await fetch(`${apiUrl}/api/artifacts/${artifactId}/document?tabId=main`, {
            headers: { cookie: readerCookie },
            signal: AbortSignal.timeout(10_000),
          });
          assert.equal(readerResponse.status, 200);
          const readerText = await readerResponse.text();
          assert.equal(readerText.includes("Primera"), true, `${viewport.name}: reader keeps first part`);
          assert.equal(readerText.includes(" mitad segunda mitad"), true, `${viewport.name}: reader keeps second part`);
          assert.equal(readerText.includes("NOTA PRIVADA MISMO DOC"), true, `${viewport.name}: reader keeps note`);

          await page.reload({ waitUntil: "domcontentloaded" });
          await page.waitForSelector(".doc-editor-content", { timeout: 15_000 });
          await page.waitForFunction(
            () =>
              document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
              document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
            null,
            { timeout: 20_000 },
          );
          await waitParagraphs(page, ["Primera", " mitad segunda mitad"], 20_000);
          await assertNoPrivateNote(`${viewport.name} after reload`, [title, "Primera", " mitad segunda mitad"]);
          const splitRows = await draftState(database, artifactId);
          const rightPart = splitRows.state.doc.content.find(
            (node) =>
              node.type === "paragraph" &&
              (node.content ?? []).map((child) => (child.type === "text" ? (child.text ?? "") : "")).join("") ===
                " mitad segunda mitad",
          );
          assert.ok(rightPart);
          await placeCaretAt(page, rightPart.attrs.nodeId, { kind: "start" });
          await page.keyboard.press("Backspace");
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} public join after reload`, [
            title,
            "Primera mitad segunda mitad",
          ]);

          await placeCaretAt(page, deliveredId, { kind: "start" });
          await page.keyboard.press("Enter");
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} start split`, [title, "Primera mitad segunda mitad"]);
          const startRows = await draftState(database, artifactId);
          const startParagraphs = startRows.state.doc.content.filter((node) => node.type === "paragraph") as {
            attrs: { nodeId: string };
            content: { type?: string; text?: string }[];
          }[];
          const fullStart = startParagraphs.find(
            (node) =>
              (node.content ?? []).map((child) => (child.type === "text" ? (child.text ?? "") : "")).join("") ===
              "Primera mitad segunda mitad",
          );
          const emptyStart = startParagraphs.find(
            (node) =>
              (node.content ?? []).map((child) => (child.type === "text" ? (child.text ?? "") : "")).join("") === "",
          );
          assert.ok(fullStart);
          assert.ok(emptyStart);
          await placeCaretAt(page, emptyStart.attrs.nodeId, { kind: "start" });
          await page.keyboard.type("NUEVO ARRIBA");
          await waitDraftBlockText(database, artifactId, emptyStart.attrs.nodeId, "NUEVO ARRIBA");
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} start split typed above`, [title, "Primera mitad segunda mitad"]);
          const typedAbovePage = await fetch(`${apiUrl}/share/${liveLink.token}`, {
            signal: AbortSignal.timeout(10_000),
          });
          assert.equal(typedAbovePage.status, 200);
          assert.equal(
            (await typedAbovePage.text()).includes("NUEVO ARRIBA"),
            false,
            `${viewport.name}: typed above stays out of the live page`,
          );
          await page.keyboard.press(undoKey);
          await waitDraftBlockText(database, artifactId, emptyStart.attrs.nodeId, "");
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} start split undo typing above`, [
            title,
            "Primera mitad segunda mitad",
          ]);
          await page.keyboard.press(redoKey);
          await waitDraftBlockText(database, artifactId, emptyStart.attrs.nodeId, "NUEVO ARRIBA");
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} start split redo typing above`, [
            title,
            "Primera mitad segunda mitad",
          ]);
          await page.reload({ waitUntil: "domcontentloaded" });
          await page.waitForSelector(".doc-editor-content", { timeout: 15_000 });
          await page.waitForFunction(
            () =>
              document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
              document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
            null,
            { timeout: 20_000 },
          );
          await assertNoPrivateNote(`${viewport.name} start split typed above reload`, [
            title,
            "Primera mitad segunda mitad",
          ]);
          await placeCaretAt(page, emptyStart.attrs.nodeId, { kind: "start" });
          await page.keyboard.press("Delete");
          await waitDraftBlockText(database, artifactId, emptyStart.attrs.nodeId, "UEVO ARRIBA");
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} start split new line Delete`, [
            title,
            "Primera mitad segunda mitad",
          ]);
          await placeCaretAt(page, emptyStart.attrs.nodeId, { kind: "end" });
          for (let index = 0; index < "UEVO ARRIBA".length; index += 1) await page.keyboard.press("Backspace");
          await waitDraftBlockText(database, artifactId, emptyStart.attrs.nodeId, "");
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} start split new line Backspace`, [
            title,
            "Primera mitad segunda mitad",
          ]);
          await placeCaretAt(page, fullStart.attrs.nodeId, { kind: "start" });
          await page.keyboard.press("Backspace");
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} start join`, [title, "Primera mitad segunda mitad"]);
          const joinedRows = await draftState(database, artifactId);
          const joinedParagraph = joinedRows.state.doc.content.find(
            (node) =>
              node.type === "paragraph" &&
              (node.content ?? []).map((child) => (child.type === "text" ? (child.text ?? "") : "")).join("") ===
                "Primera mitad segunda mitad",
          );
          assert.ok(joinedParagraph);
          mainParagraphId = joinedParagraph.attrs.nodeId;

          await placeCaretAt(page, mainParagraphId, { kind: "end" });
          await page.keyboard.press("Enter");
          await waitSaved(page, 20_000);
          await page.keyboard.type("NUEVO INDEPENDIENTE");
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} end split with new block`, [
            title,
            "Primera mitad segunda mitad",
          ]);
          const newBlockRow = await draftState(database, artifactId);
          const newParagraph = newBlockRow.state.doc.content.find(
            (node) => node.type === "paragraph" && JSON.stringify(node).includes("NUEVO INDEPENDIENTE"),
          );
          assert.ok(newParagraph);
          const newBlockId = newParagraph.attrs.nodeId;
          await placeCaretAt(page, newBlockId, { kind: "start" });
          await page.keyboard.press("Backspace");
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} mixed join hides both`, [title]);
          await page.getByRole("button", { name: "Undo", exact: true }).click();
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} undo mixed join`, [title, "Primera mitad segunda mitad"]);

          const pinnedResponse = await fetch(`${apiUrl}/share/${pinnedLink.token}`, {
            signal: AbortSignal.timeout(10_000),
          });
          assert.equal(pinnedResponse.status, 200);
          const pinnedText = await pinnedResponse.text();
          assert.equal(pinnedText.includes(title), true, `${viewport.name}: pin keeps title`);
          assert.equal(pinnedText.includes("NOTA PRIVADA MISMO DOC"), false, `${viewport.name}: pin hides note`);
          assert.equal(pinnedText.includes("NUEVO INDEPENDIENTE"), false, `${viewport.name}: pin hides new block`);

          const closed = await callMcp(apiUrl, mcpToken, "artifact_generation_update", {
            artifactId,
            idempotencyKey: `e2a-split-close-${viewport.name}-${randomUUID()}`,
            mutation: { kind: "complete" },
          });
          assert.equal(closed.status, "completed");
          await assertNoPrivateNote(`${viewport.name} after close`, [title, "Primera mitad segunda mitad"]);
          const fragmentResponse = await fetch(`${apiUrl}/api/share/${liveLink.token}/generation/fragment`, {
            signal: AbortSignal.timeout(10_000),
          });
          assert.equal(fragmentResponse.status, 200);
          const fragmentText = await fragmentResponse.text();
          assert.equal(fragmentText.includes("NOTA PRIVADA MISMO DOC"), false, `${viewport.name}: fragment note`);
          assert.equal(fragmentText.includes("NUEVO INDEPENDIENTE"), false, `${viewport.name}: fragment new`);
        } finally {
          await editor.context.close();
        }
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "editor UX keeps find above panels, outline aligned and last-active, heading references separate and keyboard reachable, Insert table/TOC and Suggesting proposals persisted",
  { skip: SKIP_BROWSER, timeout: 300_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "UX Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "UX Editor" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const editorCookie = await signInTrustedAccount(apiUrl, uiUrl, editorAccount);
      const content: unknown[] = [
        heading(nodeIdOf(1), "Informe trimestral", 1, { titleLink: true }),
        paragraph(nodeIdOf(2), "Párrafo inicial con contenido de búsqueda."),
      ];
      for (let index = 0; index < 8; index += 1) {
        content.push(heading(nodeIdOf(20 + index * 2), `Sección ${index + 1}`, index % 2 === 0 ? 2 : 3));
        content.push(
          paragraph(
            nodeIdOf(21 + index * 2),
            `Contenido de la sección ${index + 1}. ${"Texto extenso para desplazar la lectura. ".repeat(18)}`,
          ),
        );
      }
      content.push(heading(nodeIdOf(100), "Cierre", 2));
      content.push(paragraph(nodeIdOf(101), "Último párrafo visible."));
      const state = okState(rawState(content));
      const artifactId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state,
        title: "Informe trimestral",
      });

      const owner = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      const page = owner.page;
      try {
        assert.ok(await page.locator('nav[aria-label="Outline"]').isVisible(), "outline is open at desktop width");
        await page.setViewportSize({ width: 1024, height: 900 });
        await page.getByRole("button", { name: "Show outline" }).waitFor({ state: "visible", timeout: 5_000 });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.locator('nav[aria-label="Outline"]').waitFor({ state: "visible", timeout: 5_000 });

        await page.getByRole("button", { name: "Show comments" }).click();
        await page.waitForSelector("[data-doc-comments]");
        await page.locator(".doc-editor-content > p").first().click();
        await page.keyboard.press(process.platform === "darwin" ? "Meta+f" : "Control+f");
        await page.waitForSelector(".doc-find");
        await page.locator('input[aria-label="Search text"]').fill("contenido");
        await page.waitForFunction(
          () => (document.querySelector('[data-testid="doc-search-position"]')?.textContent ?? "").includes(" of "),
          null,
          { timeout: 5_000 },
        );
        const hitReport = await page.evaluate(() => {
          const buttons = Array.from(document.querySelectorAll(".doc-find button"));
          return {
            buttons: buttons.map((button) => {
              const rect = button.getBoundingClientRect();
              const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
              return {
                label: button.getAttribute("aria-label") || (button.textContent ?? "").trim(),
                hit: top === button || button.contains(top),
              };
            }),
          };
        });
        for (const label of ["Next match", "Replace all", "Close find"]) {
          const hit = hitReport.buttons.find((entry) => entry.label === label);
          assert.ok(hit, `find offers ${label}`);
          assert.equal(hit.hit, true, `find ${label} is above the comments panel`);
        }
        const beforeNext = await page.getByTestId("doc-search-position").innerText();
        await page.getByRole("button", { name: "Next match" }).click({ timeout: 3_000 });
        const afterNext = await page.getByTestId("doc-search-position").innerText();
        assert.notEqual(afterNext, beforeNext, "Next match advances while comments are open");
        await page.locator('input[aria-label="Replace with"]').fill("material");
        await page.getByRole("button", { name: "Replace all" }).click({ timeout: 3_000 });
        await page.waitForFunction(
          () => (document.querySelector(".doc-find-status")?.textContent ?? "").includes("replacements made"),
          null,
          { timeout: 5_000 },
        );
        assert.equal(
          await page
            .locator(".doc-editor-content")
            .innerText()
            .then((text) => text.includes("material de la sección")),
          true,
          "Replace all runs behind the comments rail",
        );
        await page.getByRole("button", { name: "Close find" }).click();
        await page.getByRole("button", { name: "Hide comments" }).click();

        await page.getByRole("button", { name: "Go to section: Sección 4" }).click();
        await page.waitForFunction(
          () => {
            const active = document.querySelector(".doc-outline-entry.is-active")?.textContent ?? "";
            const scroller = document.querySelector(".doc-editor-scroller");
            const headings = Array.from(
              document.querySelectorAll(".doc-editor-content h1,.doc-editor-content h2,.doc-editor-content h3"),
            );
            const target = headings.find((heading) => (heading.textContent ?? "").trim() === "Sección 4");
            if (scroller === null || target === undefined) return false;
            const offset = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
            return active.includes("Sección 4") && Math.abs(offset - 24) <= 4;
          },
          null,
          { timeout: 5_000 },
        );
        await page.getByRole("button", { name: "Go to section: Cierre" }).click();
        await page.waitForFunction(
          () => {
            const active = document.querySelector(".doc-outline-entry.is-active")?.textContent ?? "";
            const scroller = document.querySelector(".doc-editor-scroller");
            if (scroller === null) return false;
            return active.includes("Cierre") && scroller.scrollTop >= scroller.scrollHeight - scroller.clientHeight - 2;
          },
          null,
          { timeout: 5_000 },
        );

        await page.locator(".doc-editor-content h1").first().click();
        await page.getByRole("button", { name: "Insert", exact: true }).click();
        await page.waitForSelector(".doc-insert-menu");
        await page.getByRole("menuitem", { name: "Reference to section", exact: true }).click();
        await page.waitForSelector(".doc-reference-dialog");
        await page.locator(".doc-reference-entry").filter({ hasText: "Sección 4" }).first().click();
        await page.waitForSelector(".doc-editor-content .doc-internal-ref");
        const reference = await page.evaluate(() => {
          const refs = Array.from(document.querySelectorAll(".doc-editor-content .doc-internal-ref"));
          const ref = refs[refs.length - 1];
          const h1 = document.querySelector(".doc-editor-content h1");
          return {
            role: ref?.getAttribute("role") ?? null,
            tabindex: ref?.getAttribute("tabindex") ?? null,
            ariaLabel: ref?.getAttribute("aria-label") ?? null,
            parentTag: ref?.parentElement?.tagName ?? null,
            inHeading: ref?.closest("h1,h2,h3,h4,h5,h6") !== null,
            target: ref?.getAttribute("data-ref-target") ?? null,
            h1Text: (h1?.textContent ?? "").trim(),
          };
        });
        assert.equal(reference.role, "link");
        assert.equal(reference.tabindex, "0");
        assert.equal(reference.ariaLabel, "Reference to Sección 4");
        assert.equal(reference.parentTag, "P");
        assert.equal(reference.inHeading, false);
        assert.equal(reference.target, nodeIdOf(26));
        assert.equal(reference.h1Text, "Informe trimestral");
        const lastRef = page.locator(".doc-editor-content .doc-internal-ref").last();
        await lastRef.focus();
        assert.equal(
          await page.evaluate(() => String(document.activeElement?.className ?? "").includes("doc-internal-ref")),
          true,
          "reference receives keyboard focus",
        );
        await page.keyboard.press("Enter");
        await page.waitForFunction(
          (targetId) => {
            const anchor = window.getSelection()?.anchorNode ?? null;
            const element = anchor === null ? null : anchor.nodeType === 3 ? anchor.parentElement : anchor;
            return element?.closest("[data-node-id]")?.getAttribute("data-node-id") === targetId;
          },
          nodeIdOf(26),
          { timeout: 5_000 },
        );

        await page.locator(".doc-editor-content > p", { hasText: "Párrafo inicial" }).first().click();
        await page.getByRole("button", { name: "Insert", exact: true }).click();
        await page.waitForSelector(".doc-insert-menu");
        await page.getByRole("menuitem", { name: "Table", exact: true }).click();
        await page.waitForSelector('[role="dialog"][aria-label="Insert table"]');
        await page.getByRole("button", { name: "2 rows, 2 columns" }).click();
        await page.getByRole("button", { name: "Insert table", exact: true }).click();
        await page.waitForFunction(() => document.querySelector(".doc-editor-content table") !== null, null, {
          timeout: 5_000,
        });
        const refsBeforeIndex = await page.evaluate(
          () => document.querySelectorAll(".doc-editor-content [data-ref-target]").length,
        );
        await page.locator(".doc-editor-content > p", { hasText: "Párrafo inicial" }).first().click();
        await page.getByRole("button", { name: "Insert", exact: true }).click();
        await page.waitForSelector(".doc-insert-menu");
        await page.getByRole("menuitem", { name: "Table of contents", exact: true }).click();
        await page.waitForFunction(
          (before) => document.querySelectorAll(".doc-editor-content [data-ref-target]").length > before,
          refsBeforeIndex,
          { timeout: 5_000 },
        );
        const refsAfterIndex = await page.evaluate(
          () => document.querySelectorAll(".doc-editor-content [data-ref-target]").length,
        );
        await waitSaved(page, 20_000);
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector(".doc-editor-content", { timeout: 15_000 });
        await waitSaved(page, 20_000);
        assert.equal(
          await page.evaluate(
            (count) =>
              document.querySelector(".doc-editor-content table") !== null &&
              document.querySelectorAll(".doc-editor-content [data-ref-target]").length >= count,
            refsAfterIndex,
          ),
          true,
          "table and table of contents persist after reload",
        );

        await page.locator(".doc-mode-selector").click();
        await page.getByRole("menuitemradio", { name: /Suggesting/ }).click();
        await page.waitForTimeout(350);
        await page.locator(".doc-editor-content > p", { hasText: "Párrafo inicial" }).first().click();
        await page.keyboard.press("End");
        await page.keyboard.type(" ACEPTAR_UX");
        await page.waitForFunction(
          () => (document.querySelector(".doc-notice")?.textContent ?? "").includes("Suggestion sent for review."),
          null,
          { timeout: 6_000 },
        );
        assert.ok((await page.locator(".doc-suggestion-mark").count()) > 0, "typed suggestion renders its mark");
        await page.locator(".doc-editor-content > p", { hasText: "Último párrafo visible." }).first().click();
        await page.keyboard.press("End");
        await page.keyboard.type(" RECHAZAR_UX");
        await page.waitForTimeout(2500);
        const draftBeforeDecision = JSON.stringify((await draftState(database, artifactId)).state);
        assert.equal(draftBeforeDecision.includes("ACEPTAR_UX"), false, "suggestion does not mutate the draft");
        assert.equal(draftBeforeDecision.includes("RECHAZAR_UX"), false, "second suggestion does not mutate the draft");

        const editorSession = await openEditor({ browser, origin: uiUrl, artifactId, cookie: editorCookie });
        try {
          const epage = editorSession.page;
          await epage.getByRole("button", { name: "Show suggestions" }).click();
          await epage.waitForSelector("[data-doc-suggestions]");
          await epage.waitForTimeout(700);
          const acceptCard = epage.locator("[data-doc-suggestions] article", { hasText: "ACEPTAR_UX" }).first();
          await acceptCard.getByRole("button", { name: "Accept", exact: true }).click();
          await epage.waitForTimeout(1400);
          const rejectCard = epage.locator("[data-doc-suggestions] article", { hasText: "RECHAZAR_UX" }).first();
          await rejectCard.getByRole("button", { name: "Reject", exact: true }).click();
          await epage.waitForTimeout(1400);
        } finally {
          await editorSession.context.close();
        }
        const deadline = Date.now() + 10_000;
        let decided = "";
        while (Date.now() < deadline) {
          decided = JSON.stringify((await draftState(database, artifactId)).state);
          if (decided.includes("ACEPTAR_UX") && !decided.includes("RECHAZAR_UX")) break;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        assert.equal(decided.includes("ACEPTAR_UX"), true, "accepted suggestion updates the draft");
        assert.equal(decided.includes("RECHAZAR_UX"), false, "rejected suggestion never reaches the draft");
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector(".doc-editor-content", { timeout: 15_000 });
        await waitSaved(page, 20_000);
        const reloadedText = await page.locator(".doc-editor-content").innerText();
        assert.equal(reloadedText.includes("ACEPTAR_UX"), true, "reload shows the accepted text");
        assert.equal(reloadedText.includes("RECHAZAR_UX"), false, "reload excludes the rejected text");
      } finally {
        await owner.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);
