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
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

import { docV2Digest, validateDocV2State, type DocV2BlockNode, type DocV2State } from "@artiflow/domain/doc-v2";
import { buildAnchorMap } from "@artiflow/domain/doc-v2-operations";

import { createApiApp } from "../apps/api/src/app.ts";
import { createAuthHolder } from "../apps/api/src/auth-holder.ts";
import { loadConfig, type AppConfig } from "../apps/api/src/config.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { postgresDocV2Store } from "../apps/api/src/adapters/postgres/doc-v2-store.ts";
import { createRooms, type Rooms } from "../apps/api/src/collab/rooms.ts";
import { attachCollabServer, createSessionAuthorizer, type CollabServer } from "../apps/api/src/collab/socket.ts";
import { wrapDocV2PersistenceMetadata } from "../apps/api/src/domain/documents/doc-v2-tool-transport.ts";
import { publicResource } from "../apps/api/src/oauth.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { seedTrustedAccount, signInTrustedAccount } from "./helpers/trusted-accounts.ts";
import { createPkce } from "./helpers/oauth.ts";

type BrowserElement = {
  textContent: string | null;
  innerText: string | null;
  getAttribute: (name: string) => string | null;
  click: () => void;
};
type BrowserDocument = {
  querySelector: (selector: string) => BrowserElement | null;
  querySelectorAll: (selector: string) => ArrayLike<BrowserElement>;
  body: BrowserElement;
};
declare const document: BrowserDocument;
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

const okState = (input: unknown): DocV2State => {
  const validated = validateDocV2State(input);
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} at ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("invalid fixture");
  return validated.value;
};

const paragraph = (nodeId: string, text: string) => ({
  type: "paragraph",
  attrs: { nodeId },
  content: text === "" ? [] : [{ type: "text", text }],
});

const heading = (nodeId: string, text: string, level = 1) => ({
  type: "heading",
  attrs: { nodeId, level },
  content: [{ type: "text", text }],
});

const paragraphTexts = (state: DocV2State): string[] =>
  state.doc.content
    .filter((node): node is Extract<DocV2BlockNode, { type: "paragraph" }> => node.type === "paragraph")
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
  input: { ownerId: string; editorId: string; state: DocV2State; title: string },
): Promise<string> => {
  const artifactId = randomUUID();
  const revisionId = randomUUID();
  await pool.query(`insert into artifacts ("id", "ownerId", "title", "kind") values ($1, $2, $3, 'markdown')`, [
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
  await pool.query(
    `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'editor')`,
    [artifactId, input.editorId, input.ownerId],
  );
  return artifactId;
};

const draftState = async (database: Database, artifactId: string): Promise<{ seq: number; state: DocV2State }> => {
  const rows = await database.pool.query<{ seq: number; state: unknown }>(
    `select seq, state from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
    [artifactId],
  );
  const row = rows.rows[0];
  assert.ok(row);
  const validated = validateDocV2State(row.state);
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
    headers: { cookie: input.cookie },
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
}): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await input.browser.newContext({ viewport: { width: 1440, height: 900 } });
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
    await page.waitForSelector(".docv2-editor-content", { timeout: 8_000 });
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
    () =>
      document.querySelector('[data-testid="docv2-connection"]')?.textContent === "Connected" &&
      document.querySelector('[data-testid="docv2-save"]')?.textContent === "Saved",
    null,
    { timeout: 20_000 },
  );
  return { context, page };
};

const waitSaved = async (page: Page, timeout = 15_000): Promise<void> => {
  await page.waitForFunction(
    () => document.querySelector('[data-testid="docv2-save"]')?.textContent === "Saved",
    null,
    {
      timeout,
    },
  );
};

const waitParagraphs = async (page: Page, expected: readonly string[], timeout = 15_000): Promise<void> => {
  try {
    await page.waitForFunction(
      (texts) => {
        const actual = Array.from(document.querySelectorAll(".docv2-editor-content > p")).map(
          (node) => node.textContent ?? "",
        );
        return texts.every((text) => actual.includes(text));
      },
      [...expected],
      { timeout },
    );
  } catch (error) {
    const actual = await page.evaluate(() => ({
      texts: Array.from(document.querySelectorAll(".docv2-editor-content > p")).map((node) => node.textContent ?? ""),
      conflict: document.querySelector(".docv2-conflict-bar")?.textContent ?? null,
      save: document.querySelector('[data-testid="docv2-save"]')?.textContent,
      connection: document.querySelector('[data-testid="docv2-connection"]')?.textContent,
    }));
    throw new Error(
      `paragraphs did not converge: expected ${JSON.stringify(expected)} actual ${JSON.stringify(actual)} (${error instanceof Error ? error.message : "timeout"})`,
    );
  }
};

const placeCaretAtEnd = async (page: Page, nodeId: string): Promise<void> => {
  const selector = `.docv2-editor-content [data-node-id="${nodeId}"]`;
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
      if (host.document.querySelector(".docv2-conflict-bar") !== null) host.__c1aConflictSeen = 1;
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
      if (key === null || !key.includes("doc-v2:outbox")) continue;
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
    docV2NewDocs: true,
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
      docV2Persistence: wrapDocV2PersistenceMetadata(postgresDocV2Store(database)),
      debounceMs: 20,
      log: () => undefined,
    });
    const holder = createAuthHolder({ config, database });
    const app = createApiApp({ config, database, store: workspace.store, auth: holder, docV2Rooms: rooms });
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
      process.execPath,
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
      await a.page.waitForSelector(".docv2-editor-content");
      await b.page.waitForSelector(".docv2-editor-content");
      await waitParagraphs(a.page, [finalA, finalB], 20_000);
      await waitParagraphs(b.page, [finalA, finalB], 20_000);
      const stored = await draftState(database, artifactId);
      assert.deepEqual(paragraphTexts(stored.state), [finalA, finalB]);
      assert.equal(docV2Digest(stored.state), docV2Digest(stored.state));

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
      const mcpFirst = await callMcp(apiUrl, mcpToken, "document_v2_apply", mcpArgs);
      assert.equal(mcpFirst.replayed, false);
      await waitParagraphs(a.page, [finalA, finalB, "MCP concurrent proof"], 20_000);
      await waitParagraphs(b.page, [finalA, finalB, "MCP concurrent proof"], 20_000);
      const mcpReplay = await callMcp(apiUrl, mcpToken, "document_v2_apply", mcpArgs);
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
        if ((await sa.page.locator(".docv2-conflict-bar").count()) > 0) conflictPage = sa.page;
        else if ((await sb.page.locator(".docv2-conflict-bar").count()) > 0) conflictPage = sb.page;
        else await sa.page.waitForTimeout(100);
      }
      assert.ok(conflictPage !== null, "the losing concurrent writer surfaced a conflict");
      const otherPage = conflictPage === sa.page ? sb.page : sa.page;
      const conflictText = await conflictPage.locator(".docv2-conflict-bar").innerText();
      assert.match(conflictText, /REMOTE|LOCAL/, "the conflict names the competing drafts");
      const incomingText = await conflictPage.locator('[data-testid="docv2-conflict-remote"]').innerText();
      const localText = await conflictPage.locator('[data-testid="docv2-conflict-local"]').innerText();
      assert.match(incomingText, /REMOTE|LOCAL/);
      assert.match(localText, /REMOTE|LOCAL/);
      assert.notEqual(incomingText, localText, "both competing texts stay visible");
      assert.match(`${incomingText} ${localText}`, /REMOTE/);
      assert.match(`${incomingText} ${localText}`, /LOCAL/);
      const tailEditor = conflictPage.locator(`.docv2-editor-content [data-node-id="${nodeIdOf(13)}"]`);
      await tailEditor.click();
      await conflictPage.keyboard.press("End");
      await conflictPage.keyboard.type(" still writable");
      await waitParagraphs(otherPage, ["Tail:  still writable"], 20_000);
      assert.match(await conflictPage.locator(".docv2-conflict-bar").innerText(), /REMOTE|LOCAL/);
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
      await offlinePage.waitForSelector(".docv2-editor-content");
      await offlinePage.waitForFunction(
        () => document.querySelector('[data-testid="docv2-save"]')?.textContent === "Saved",
        null,
        { timeout: 20_000 },
      );
      const onlinePage = await openEditor({ browser, origin: uiUrl, artifactId: offlineId, cookie: ownerCookie });
      await placeCaretAtEnd(offlinePage, nodeIdOf(22));
      await placeCaretAtEnd(onlinePage.page, nodeIdOf(23));
      offline = true;
      for (const pair of pairs) pair.server.close();
      pairs.clear();
      await offlinePage.waitForFunction(
        () => document.querySelector('[data-testid="docv2-connection"]')?.textContent !== "Connected",
        null,
        { timeout: 10_000 },
      );
      await offlinePage.waitForTimeout(250);
      await typeBurst(offlinePage, "local", 140, 180);
      await typeBurst(onlinePage.page, "remote", 140, 180);
      await offlinePage.waitForFunction(
        () => document.querySelector('[data-testid="docv2-save"]')?.textContent === "Unsaved changes",
        null,
        { timeout: 10_000 },
      );
      const offlinePair = await offlinePage.evaluate(() => ({
        connection: document.querySelector('[data-testid="docv2-connection"]')?.textContent,
        save: document.querySelector('[data-testid="docv2-save"]')?.textContent,
      }));
      assert.equal(offlinePair.connection, "Offline");
      assert.equal(offlinePair.save, "Unsaved changes");
      assert.equal(offlinePair.save.includes("Saving"), false, "offline never shows Saving");
      await waitParagraphs(onlinePage.page, ["Offline: ", "Online: remote"], 15_000);
      offline = false;
      await offlinePage.waitForFunction(
        () =>
          document.querySelector('[data-testid="docv2-connection"]')?.textContent === "Connected" &&
          document.querySelector('[data-testid="docv2-save"]')?.textContent === "Saved",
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
        const saveNode = host.document.querySelector('[data-testid="docv2-save"]');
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
        () => document.querySelector(".docv2-editor-content h2")?.textContent === "Segundo: ",
        null,
        { timeout: 15_000 },
      );
      await cb.page.waitForFunction(
        () => document.querySelector(".docv2-editor-content h2")?.textContent === "Segundo: ",
        null,
        { timeout: 15_000 },
      );
      assert.equal(
        await ca.page.evaluate(
          (nodeId) => document.querySelector(`.docv2-editor-content [data-node-id="${nodeId}"]`)?.textContent,
          nodeIdOf(42),
        ),
        "Primero: ",
        "toolbar conversion changed only the cursor block",
      );

      await placeCaretAtEnd(ca.page, nodeIdOf(43));
      await ca.page.keyboard.press("Enter");
      await ca.page.keyboard.type("/heading 3");
      await ca.page.waitForSelector("[data-docv2-slash-menu]", { timeout: 5_000 });
      await ca.page.keyboard.press("Enter");
      await ca.page.keyboard.type("Nuevo bloque");
      await ca.page.waitForFunction(
        () => document.querySelector(".docv2-editor-content h3")?.textContent === "Nuevo bloque",
        null,
        { timeout: 15_000 },
      );
      await cb.page.waitForFunction(
        () => document.querySelector(".docv2-editor-content h3")?.textContent === "Nuevo bloque",
        null,
        { timeout: 15_000 },
      );

      await placeCaretAtEnd(ca.page, nodeIdOf(42));
      await ca.page.keyboard.type("local");
      await waitParagraphs(cb.page, ["Primero: local", "Cuarto: "], 20_000);
      await placeCaretAtEnd(cb.page, nodeIdOf(45));
      await cb.page.keyboard.type("remoto");
      await waitParagraphs(ca.page, ["Primero: local", "Cuarto: remoto"], 20_000);
      await ca.page.getByRole("button", { name: "Undo" }).click();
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
      await ca.page.waitForSelector(".docv2-editor-content");
      await ca.page.waitForFunction(
        () =>
          document.querySelector(".docv2-editor-content h2")?.textContent === "Segundo: " &&
          document.querySelector(".docv2-editor-content h3")?.textContent === "Nuevo bloque" &&
          Array.from(document.querySelectorAll(".docv2-editor-content > p")).some(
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
        kind: "markdown",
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
          const node = document.querySelector(`.docv2-editor-content [data-node-id="${reservationId}"]`);
          return (
            node?.getAttribute("data-reservation-state") === "pending" &&
            (node.textContent ?? "").includes("Agent is working: Reserva humana")
          );
        },
        d2Reservations[0]!.id,
        { timeout: 20_000 },
      );
      const reservationParagraph = d2.page.locator(`.docv2-editor-content [data-node-id="${d2Reservations[0]!.id}"]`);
      await reservationParagraph.click();
      await d2.page.keyboard.press("End");
      await d2.page.keyboard.type("editable a mano");
      await waitSaved(d2.page, 20_000);
      const afterHumanEdit = await draftState(database, d2ArtifactId);
      const humanEditedState = JSON.stringify(afterHumanEdit.state);
      assert.equal(humanEditedState.includes("editable a mano"), true);
      assert.equal(humanEditedState.includes("[!pending] Reserva humana"), false);
      const delivery = await callMcp(apiUrl, mcpToken, "document_v2_apply", {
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
          Array.from(document.querySelectorAll(".docv2-editor-content > p")).some(
            (node) => node.textContent === "Entrega posterior desde MCP.",
          ),
        null,
        { timeout: 20_000 },
      );
      await d2.page.reload({ waitUntil: "domcontentloaded" });
      await d2.page.waitForSelector(".docv2-editor-content");
      await d2.page.waitForFunction(
        (reservationId) =>
          document.querySelector(`.docv2-editor-content [data-node-id="${reservationId}"]`)?.textContent ===
            "editable a mano" &&
          Array.from(document.querySelectorAll(".docv2-editor-content > p")).some(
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
        predicate: (state: DocV2State) => boolean,
        timeout = 20_000,
      ): Promise<{ seq: number; state: DocV2State }> => {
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
      const literalSelector = `.docv2-editor-content [data-node-id="${nodeIdOf(62)}"]`;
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
        kind: "markdown",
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
          const node = document.querySelector(`.docv2-editor-content [data-node-id="${id}"]`);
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
      const reservationNode = d2.page.locator(`.docv2-editor-content [data-node-id="${reservationId}"]`);
      await reservationNode.click();
      await d2.page.keyboard.press("End");
      await d2.page.keyboard.type("Notas humanas");
      await waitSaved(d2.page, 20_000);
      await d2.page.waitForFunction(
        (id) => document.querySelector(`.docv2-editor-content [data-node-id="${id}"]`)?.textContent === "Notas humanas",
        reservationId,
        { timeout: 20_000 },
      );
      const humanEdit = await d2.page.evaluate((id) => {
        const node = document.querySelector(`.docv2-editor-content [data-node-id="${id}"]`);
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

      const nodeTextOf = (state: DocV2State, nodeId: string): string => {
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
      await readerPage.waitForSelector(".docv2-editor-content", { timeout: 20_000 });
      await readerPage.waitForFunction(
        () => {
          const editor = document.querySelector(".docv2-editor-content");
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
        const editor = document.querySelector(".docv2-editor-content");
        return {
          shell: document.querySelector("[data-doc-v2-editor]") !== null,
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

      const delivery = await callMcp(apiUrl, mcpToken, "document_v2_apply", {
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
      await d2.page.waitForSelector(".docv2-editor-content");
      await d2.page.waitForFunction(
        (id) =>
          document.querySelector(`.docv2-editor-content [data-node-id="${id}"]`)?.textContent === "Notas humanas" &&
          Array.from(document.querySelectorAll(".docv2-editor-content > p")).some(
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
