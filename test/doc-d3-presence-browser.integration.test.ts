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

import { validateDocState, type DocState } from "@artiflow/domain/doc";
import { buildAnchorMap } from "@artiflow/domain/doc-operations";

import { createApiApp } from "../apps/api/src/app.ts";
import { createAuthHolder } from "../apps/api/src/auth-holder.ts";
import { loadConfig, type AppConfig } from "../apps/api/src/config.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { postgresDocStore } from "../apps/api/src/adapters/postgres/doc-store.ts";
import { createRooms, type Rooms } from "../apps/api/src/collab/rooms.ts";
import { attachCollabServer, createSessionAuthorizer, type CollabServer } from "../apps/api/src/collab/socket.ts";
import { wrapDocPersistenceMetadata } from "../apps/api/src/application/doc/transport.ts";
import { publicResource } from "../apps/api/src/oauth.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { seedTrustedAccount, signInTrustedAccount } from "./helpers/trusted-accounts.ts";
import { createPkce } from "./helpers/oauth.ts";

type BrowserElement = {
  textContent: string | null;
  innerText: string | null;
  getAttribute: (name: string) => string | null;
  getBoundingClientRect: () => {
    top: number;
    bottom: number;
    left: number;
    right: number;
    width: number;
    height: number;
  };
  closest: (selector: string) => BrowserElement | null;
  querySelector: (selector: string) => BrowserElement | null;
  querySelectorAll: (selector: string) => ArrayLike<BrowserElement>;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  className?: unknown;
  parentElement: BrowserElement | null;
};
type BrowserDocument = {
  querySelector: (selector: string) => BrowserElement | null;
  querySelectorAll: (selector: string) => ArrayLike<BrowserElement>;
  activeElement: BrowserElement | null;
  body: BrowserElement;
};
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
  } | null;
  matchMedia: (query: string) => { matches: boolean };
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
      client_name: "D3 presence browser e2e",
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
  readOnly?: boolean;
  tabId?: string;
}): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await input.browser.newContext({ viewport: input.viewport ?? { width: 1200, height: 600 } });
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
  page.on("pageerror", (error) => console.log("[d3 pageerror]", error.message));
  const query = input.tabId === undefined ? "" : `?tab=${encodeURIComponent(input.tabId)}`;
  await page.goto(`${input.origin}/edit/${input.artifactId}${query}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".doc-editor-content", { timeout: 12_000 });
  await page.waitForFunction(
    (readOnly) =>
      document.querySelector('[data-testid="doc-connection"]')?.textContent ===
        (readOnly ? "Read-only" : "Connected") &&
      document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
    input.readOnly === true,
    { timeout: 25_000 },
  );
  return { context, page };
};

type PresenceView = {
  tabId: string | null;
  people: { id: string; name: string; self: boolean }[];
  save: string;
  generation: string;
  generationState: string | null;
  follow: string | null;
  pressed: string | null;
};

const presenceOf = (page: Page): Promise<PresenceView | null> =>
  page.evaluate(() => {
    const bar = document.querySelector('[data-testid="doc-presence"]');
    if (bar === null) return null;
    const people = Array.from(bar.querySelectorAll(".doc-presence-person")).map((node) => ({
      id: node.getAttribute("data-person-id") ?? "",
      name: (node.textContent ?? "").trim().replace(/ · (cursor|selection)$/, ""),
      self: node.getAttribute("data-self") === "true",
    }));
    const follow = bar.querySelector('[data-testid="doc-presence-follow"]');
    return {
      tabId: bar.getAttribute("data-tab-id"),
      people,
      save: bar.querySelector('[data-testid="doc-presence-save"]')?.getAttribute("data-save") ?? "",
      generation: (bar.querySelector('[data-testid="doc-generation-status"]')?.textContent ?? "").trim(),
      generationState: bar.querySelector('[data-testid="doc-generation-status"]')?.getAttribute("data-state") ?? null,
      follow: follow === null ? null : (follow.textContent ?? "").trim(),
      pressed: follow === null ? null : follow.getAttribute("aria-pressed"),
    };
  });

const waitPresence = async (
  page: Page,
  expected: {
    people?: string[];
    excludes?: string[];
    save?: string;
    generation?: string;
    targetId?: string;
  },
  timeout = 25_000,
): Promise<PresenceView> => {
  const deadline = Date.now() + timeout;
  let last: PresenceView | null = null;
  while (Date.now() < deadline) {
    last = await presenceOf(page);
    if (last !== null) {
      const names = last.people.map((person) => person.name);
      const matches = (actual: string, name: string): boolean => actual === name || actual.startsWith(`${name} · `);
      const peopleOk =
        (expected.people === undefined ||
          expected.people.every((name) => names.some((actual) => matches(actual, name)))) &&
        (expected.excludes === undefined ||
          expected.excludes.every((name) => !names.some((actual) => matches(actual, name))));
      const saveOk = expected.save === undefined || last.save === expected.save;
      const generationOk = expected.generation === undefined || last.generation === expected.generation;
      const targetOk =
        expected.targetId === undefined ||
        (await page.evaluate((id) => {
          const node = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
          return node?.getAttribute("data-agent-target") === "true";
        }, expected.targetId)) === true;
      if (peopleOk && saveOk && generationOk && targetOk) return last;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(`presence did not match ${JSON.stringify(expected)}: ${JSON.stringify(last)}`);
};

const readSelection = (page: Page) =>
  page.evaluate(() => {
    const selection = window.getSelection();
    const active = document.activeElement;
    return {
      text: selection?.toString() ?? "",
      collapsed: selection?.isCollapsed ?? true,
      anchorOffset: selection?.anchorOffset ?? 0,
      focusOffset: selection?.focusOffset ?? 0,
      activeClass: typeof active?.className === "string" ? active.className : "",
      activeLabel: active?.getAttribute("aria-label") ?? null,
    };
  });

const END_OF_LINE_KEY = process.platform === "darwin" ? "Meta+ArrowRight" : "End";
const WORD_SELECTION_ATTEMPTS = 3;

type WordSelectionDebug = {
  text: string | null;
  activeClass: string;
  selection: string;
  editorSelection: string;
  anchorOffset: number;
  focusOffset: number;
};

type EditorContent = Element & {
  editor?: {
    state: {
      selection: { from: number; to: number };
      doc: { textBetween: (from: number, to: number) => string };
    };
  };
};

const selectLastWord = async (page: Page, nodeId: string, word: string): Promise<void> => {
  let debug: WordSelectionDebug | null = null;
  for (let attempt = 0; attempt < WORD_SELECTION_ATTEMPTS; attempt += 1) {
    await page.locator(`.doc-editor-content [data-node-id="${nodeId}"]`).first().click();
    await page.keyboard.press(END_OF_LINE_KEY);
    for (let index = 0; index < word.length; index += 1) {
      await page.keyboard.press("Shift+ArrowLeft");
    }
    const deadline = Date.now() + 1_000;
    while (Date.now() < deadline) {
      debug = await page.evaluate((id): WordSelectionDebug => {
        const text = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent ?? null;
        const active = document.activeElement;
        const selection = window.getSelection();
        const state = (document.querySelector(".doc-editor-content") as EditorContent | null)?.editor?.state;
        return {
          text,
          activeClass: typeof active?.className === "string" ? active.className : "",
          selection: selection?.toString() ?? "",
          editorSelection: state?.doc.textBetween(state.selection.from, state.selection.to) ?? "",
          anchorOffset: selection?.anchorOffset ?? -1,
          focusOffset: selection?.focusOffset ?? -1,
        };
      }, nodeId);
      if (debug.selection === word && debug.editorSelection === word) return;
      await page.waitForTimeout(50);
    }
  }
  assert.equal(debug?.selection ?? null, word, `selecting ${word}: ${JSON.stringify(debug)}`);
};

const readScroll = (page: Page, targetId: string) =>
  page.evaluate((id) => {
    const scroller = document.querySelector(".doc-editor-scroller");
    const target = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
    const scrollerRect = scroller?.getBoundingClientRect?.() ?? null;
    const targetRect = target?.getBoundingClientRect?.() ?? null;
    return {
      scrollTop: scroller?.scrollTop ?? 0,
      scrollHeight: scroller?.scrollHeight ?? 0,
      clientHeight: scroller?.clientHeight ?? 0,
      targetTop: targetRect?.top ?? null,
      targetBottom: targetRect?.bottom ?? null,
      scrollerTop: scrollerRect?.top ?? null,
      scrollerBottom: scrollerRect?.bottom ?? null,
      targetFocused: document.activeElement === target,
    };
  }, targetId);

const setScroll = (page: Page, top: number) =>
  page.evaluate((value) => {
    const scroller = document.querySelector(".doc-editor-scroller") as unknown as { scrollTop: number } | null;
    if (scroller !== null) scroller.scrollTop = value;
    return scroller?.scrollTop ?? 0;
  }, top);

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
  let server: ReturnType<typeof serve> | null = null;
  let collab: CollabServer | null = null;
  let rooms: Rooms | null = null;
  let vite: ChildProcess | null = null;
  let admin: Pool | null = null;
  let databaseName = "";
  const rawUrl = new URL(DATABASE_URL);
  admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `artiflow_d3_presence_${randomUUID().replaceAll("-", "")}`;
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  const databaseUrl = new URL(rawUrl.toString());
  databaseUrl.pathname = `/${databaseName}`;
  const database = createDatabase(databaseUrl.toString());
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
  "D3 presence per tab shows people and MCP sessions apart from saving, follows, cancels on interaction, keeps selection and respects permissions",
  { skip: SKIP_BROWSER, timeout: 300_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "D3 Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "D3 Editor" });
      const tabAccount = await seedTrustedAccount(database, { name: "D3 Tab" });
      const readerAccount = await seedTrustedAccount(database, { name: "D3 Reader" });
      const outsiderAccount = await seedTrustedAccount(database, { name: "D3 Outsider" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const editorCookie = await signInTrustedAccount(apiUrl, uiUrl, editorAccount);
      const tabCookie = await signInTrustedAccount(apiUrl, uiUrl, tabAccount);
      const readerCookie = await signInTrustedAccount(apiUrl, uiUrl, readerAccount);
      const outsiderCookie = await signInTrustedAccount(apiUrl, uiUrl, outsiderAccount);
      const mcpToken = await earnToken({
        baseUrl: apiUrl,
        origin: uiUrl,
        cookie: ownerCookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: uiUrl }),
      });
      const outline = [
        { label: "Inicio" },
        { label: "Uno" },
        { label: "Dos" },
        { label: "Tres" },
        { label: "Destino A" },
        { label: "Secreto-Pendiente" },
      ];
      const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
        title: "Presencia D3",
        kind: "doc",
        outline,
        idempotencyKey: `d3-start-${randomUUID()}`,
      });
      const artifactId = String(started.artifactId);
      const sessionId = String(started.sessionId);
      const reservations = started.reservations as { id: string; label: string }[];
      assert.equal(reservations.length, outline.length);
      for (const account of [editorAccount, tabAccount]) {
        await database.pool.query(
          `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'editor')`,
          [artifactId, account.userId, ownerAccount.userId],
        );
      }
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'reader')`,
        [artifactId, readerAccount.userId, ownerAccount.userId],
      );
      const first = reservations[0]!.id;
      const second = reservations[1]!.id;
      const third = reservations[2]!.id;
      const fourth = reservations[3]!.id;
      const targetA = reservations[4]!.id;
      const targetB = reservations[5]!.id;
      const initialDelivery = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId,
        baseSeq: (await draftState(database, artifactId)).seq,
        idempotencyKey: `d3-delivery-${randomUUID()}`,
        ops: [
          { op: "replace_markdown", node: { nodeId: first }, markdown: "Prefijo seleccion clave\n" },
          {
            op: "replace_markdown",
            node: { nodeId: second },
            markdown: `Bloque dos ${"contenido largo ".repeat(35)}\n`,
          },
          {
            op: "replace_markdown",
            node: { nodeId: third },
            markdown: `Bloque tres ${"contenido largo ".repeat(35)}\n`,
          },
          {
            op: "replace_markdown",
            node: { nodeId: fourth },
            markdown: `Bloque cuatro ${"contenido largo ".repeat(35)}\n`,
          },
        ],
        generation: { sessionId },
      });
      assert.equal(initialDelivery.error, undefined, JSON.stringify(initialDelivery));

      const owner = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      const editor = await openEditor({ browser, origin: uiUrl, artifactId, cookie: editorCookie });
      await waitPresence(owner.page, {
        people: ["D3 Owner (you)", "D3 Editor"],
        save: "Saved",
        generation: "Agent is working",
      });
      await waitPresence(editor.page, {
        people: ["D3 Owner", "D3 Editor (you)"],
        save: "Saved",
        generation: "Agent is working",
      });
      assert.equal((await presenceOf(owner.page))?.tabId, "main");
      await selectLastWord(owner.page, first, "clave");
      const selectionBeforeIntent = await readSelection(owner.page);
      assert.equal(selectionBeforeIntent.text, "clave");
      assert.match(selectionBeforeIntent.activeClass ?? "", /doc-editor-content/);
      await setScroll(owner.page, 0);
      const scrollBeforeIntent = await readScroll(owner.page, targetA);
      assert.equal(scrollBeforeIntent.scrollTop, 0);

      const intentA = await callMcp(apiUrl, mcpToken, "artifact_generation_update", {
        artifactId,
        idempotencyKey: `d3-intent-a-${randomUUID()}`,
        mutation: { kind: "intent", intent: { label: "NOTA-PRIVADA", reservationId: targetA } },
      });
      assert.equal(intentA.error, undefined, JSON.stringify(intentA));
      await waitPresence(owner.page, {
        generation: "Agent is writing NOTA-PRIVADA",
        targetId: targetA,
      });
      await waitPresence(editor.page, {
        generation: "Agent is writing NOTA-PRIVADA",
        targetId: targetA,
      });
      await owner.page.waitForFunction(
        (id) =>
          document
            .querySelector(`.doc-editor-content [data-node-id="${id}"]`)
            ?.getAttribute("data-reservation-active") === "true",
        targetA,
        { timeout: 15_000 },
      );
      const selectionAfterIntent = await readSelection(owner.page);
      assert.equal(selectionAfterIntent.text, "clave", "the highlighted agent target never steals the selection");
      assert.match(selectionAfterIntent.activeClass ?? "", /doc-editor-content/);
      const scrollAfterIntent = await readScroll(owner.page, targetA);
      assert.equal(scrollAfterIntent.scrollTop, 0, "an off-screen agent target does not scroll until Follow");
      assert.equal(scrollAfterIntent.targetFocused, false);

      await owner.page.getByTestId("doc-presence-follow").click();
      await owner.page.waitForFunction(
        () =>
          (document.querySelector('[data-testid="doc-presence-follow"]')?.textContent ?? "").trim() ===
          "Stop following",
        null,
        { timeout: 5_000 },
      );
      await owner.page.waitForFunction(
        (id) => {
          const scroller = document.querySelector(".doc-editor-scroller");
          const target = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
          if (scroller === null || target === null) return false;
          const s = scroller.getBoundingClientRect();
          const t = target.getBoundingClientRect();
          return t.top >= s.top && t.bottom <= s.bottom;
        },
        targetA,
        { timeout: 8_000 },
      );
      const followedScroll = await readScroll(owner.page, targetA);
      assert.ok(followedScroll.scrollTop > 0, "Follow moves the scroller to the agent target");
      assert.equal(followedScroll.targetFocused, false, "Follow highlights and scrolls without focusing the target");

      await owner.page.locator(`.doc-editor-content [data-node-id="${fourth}"]`).click();
      await owner.page.waitForFunction(
        () => (document.querySelector('[data-testid="doc-presence-follow"]')?.textContent ?? "").trim() === "Follow",
        null,
        { timeout: 5_000 },
      );
      await setScroll(owner.page, 0);
      const intentB = await callMcp(apiUrl, mcpToken, "artifact_generation_update", {
        artifactId,
        idempotencyKey: `d3-intent-b-${randomUUID()}`,
        mutation: { kind: "intent", intent: { label: "NOTA-PRIVADA", reservationId: targetB } },
      });
      assert.equal(intentB.error, undefined, JSON.stringify(intentB));
      await waitPresence(owner.page, { generation: "Agent is writing NOTA-PRIVADA", targetId: targetB });
      await owner.page.waitForTimeout(350);
      const pausedScroll = await readScroll(owner.page, targetB);
      assert.equal(pausedScroll.scrollTop, 0, "a cancelled follow never jumps to the next agent target");
      assert.equal((await presenceOf(owner.page))?.follow, "Follow");

      await owner.page.getByTestId("doc-presence-follow").click();
      await owner.page.waitForFunction(
        (id) => {
          const scroller = document.querySelector(".doc-editor-scroller");
          const target = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
          if (scroller === null || target === null) return false;
          const s = scroller.getBoundingClientRect();
          const t = target.getBoundingClientRect();
          return scroller.scrollTop > 0 && t.top >= s.top && t.bottom <= s.bottom;
        },
        targetB,
        { timeout: 8_000 },
      );
      await owner.page.mouse.move(600, 400);
      await owner.page.mouse.wheel(0, -80);
      await owner.page.waitForFunction(
        () => (document.querySelector('[data-testid="doc-presence-follow"]')?.textContent ?? "").trim() === "Follow",
        null,
        { timeout: 5_000 },
      );

      await setScroll(owner.page, 0);
      await selectLastWord(owner.page, first, "clave");
      const beforeConcurrent = await readSelection(owner.page);
      assert.equal(beforeConcurrent.text, "clave");
      await editor.page.locator(`.doc-editor-content [data-node-id="${first}"]`).click();
      await editor.page.keyboard.press("Home");
      await editor.page.keyboard.type("Nuevo ");
      await owner.page.waitForFunction(
        (id) =>
          document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent ===
          "Nuevo Prefijo seleccion clave",
        first,
        { timeout: 20_000 },
      );
      const afterConcurrent = await readSelection(owner.page);
      assert.equal(afterConcurrent.text, "clave", "concurrent editing before the selection keeps the selected text");
      assert.match(afterConcurrent.activeClass ?? "", /doc-editor-content/);
      const conflictOnOwner = await owner.page.locator(".doc-conflict-bar").count();
      assert.equal(conflictOnOwner, 0);
      await waitPresence(owner.page, { save: "Saved", generation: "Agent is writing NOTA-PRIVADA" });

      await owner.page.reload({ waitUntil: "domcontentloaded" });
      await owner.page.waitForSelector(".doc-editor-content", { timeout: 12_000 });
      await waitPresence(owner.page, {
        people: ["D3 Owner (you)", "D3 Editor"],
        save: "Saved",
        generation: "Agent is writing NOTA-PRIVADA",
        targetId: targetB,
      });

      const createTab = await fetch(`${apiUrl}/api/artifacts/${artifactId}/tabs`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: uiUrl, cookie: ownerCookie },
        body: JSON.stringify({ tabId: "chapter", name: "Chapter" }),
      });
      assert.equal(createTab.status, 201, await createTab.text());
      const chapterState = validateDocState({
        formatVersion: 2,
        kind: "doc",
        doc: {
          type: "doc",
          attrs: { schemaVersion: 1 },
          content: [
            {
              type: "heading",
              attrs: { nodeId: `n_${randomUUID().replaceAll("-", "")}`, level: 1 },
              content: [{ type: "text", text: "Chapter tab" }],
            },
            {
              type: "paragraph",
              attrs: { nodeId: `n_${randomUUID().replaceAll("-", "")}` },
              content: [{ type: "text", text: "Contenido de otra pestaña" }],
            },
          ],
        },
      });
      assert.equal(chapterState.ok, true);
      if (!chapterState.ok) throw new Error("invalid chapter fixture");
      await database.pool.query(
        `update "documentDrafts" set "formatVersion" = 2, state = $3::jsonb, anchors = '[]'::jsonb, "anchorMap" = $4::jsonb where "artifactId" = $1 and "tabId" = $2`,
        [artifactId, "chapter", JSON.stringify(chapterState.value), JSON.stringify(buildAnchorMap([]))],
      );
      const tabUser = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: tabCookie,
        tabId: "chapter",
      });
      await waitPresence(tabUser.page, {
        people: ["D3 Tab (you)"],
        save: "Saved",
        generation: "No MCP session",
      });
      const mainPresence = await presenceOf(owner.page);
      assert.deepEqual(
        mainPresence?.people.map((person) => person.name.replace(/ · (cursor|selection)$/, "")),
        ["D3 Owner (you)", "D3 Editor"],
        "a person in another tab is not present on the main tab",
      );
      const tabPresence = await presenceOf(tabUser.page);
      assert.equal(tabPresence?.tabId, "chapter");
      assert.equal(
        tabPresence?.people.some((person) => person.name.includes("D3 Editor")),
        false,
      );
      await tabUser.context.close();

      const reader = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: readerCookie,
        readOnly: true,
      });
      assert.equal(await reader.page.locator('[data-testid="doc-presence"]').count(), 0);
      const readerText = await reader.page.locator("body").innerText();
      assert.equal(readerText.includes("NOTA-PRIVADA"), false, "readers never see private agent notes");
      assert.equal(readerText.includes("Secreto-Pendiente"), false, "readers never see pending private labels");
      const readerLive = await fetch(`${apiUrl}/api/artifacts/${artifactId}/generation/live?tab=main`, {
        headers: { cookie: readerCookie },
        signal: AbortSignal.timeout(10_000),
      });
      assert.equal(readerLive.status, 200);
      const readerLiveBody = (await readerLive.json()) as {
        generation?: { currentIntent?: unknown; reservations?: unknown[] };
      };
      assert.equal(readerLiveBody.generation?.currentIntent ?? null, null);
      assert.deepEqual(readerLiveBody.generation?.reservations ?? [], []);
      assert.equal(JSON.stringify(readerLiveBody).includes("NOTA-PRIVADA"), false);

      const outsiderLive = await fetch(`${apiUrl}/api/artifacts/${artifactId}/generation/live?tab=main`, {
        headers: { cookie: outsiderCookie },
        signal: AbortSignal.timeout(10_000),
      });
      assert.equal(outsiderLive.status, 404);
      const outsiderDocument = await fetch(`${apiUrl}/api/artifacts/${artifactId}/document?tab=main`, {
        headers: { cookie: outsiderCookie },
        signal: AbortSignal.timeout(10_000),
      });
      assert.equal(outsiderDocument.status, 404);

      await reader.context.close();
      await owner.context.close();
      await editor.context.close();
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);
