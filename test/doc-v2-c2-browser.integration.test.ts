import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

import { canonicalDocV2Bytes, validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import { buildAnchorMap } from "@artiflow/domain/doc-v2-operations";

import { createApiApp } from "../apps/api/src/app.ts";
import { createAuthHolder } from "../apps/api/src/auth-holder.ts";
import { loadConfig, type AppConfig } from "../apps/api/src/config.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { postgresDocV2Store } from "../apps/api/src/adapters/postgres/doc-v2-store.ts";
import { createRooms, type Rooms } from "../apps/api/src/collab/rooms.ts";
import { attachCollabServer, createSessionAuthorizer } from "../apps/api/src/collab/socket.ts";
import { wrapDocV2PersistenceMetadata } from "../apps/api/src/domain/documents/doc-v2-tool-transport.ts";
import { memoryStore, type MemoryDriver } from "./helpers/storage-fakes.ts";
import { seedTrustedAccount, signInTrustedAccount } from "./helpers/trusted-accounts.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const READY = Boolean(DATABASE_URL && process.env.ARTIFLOW_AUTH_SECRET);
const SKIP = READY ? false : "DATABASE_URL or ARTIFLOW_AUTH_SECRET missing; run with --env-file=.env.local";
const SKIP_BROWSER = SKIP || !existsSync(chromium.executablePath()) ? "Playwright Chromium missing" : false;
const MODIFIER = process.platform === "darwin" ? "Meta" : "Control";

type TestElement = { textContent: string | null; getAttribute(name: string): string | null };
declare const document: {
  querySelector(selector: string): TestElement | null;
  querySelectorAll(selector: string): ArrayLike<TestElement>;
};
declare const navigator: { clipboard: { writeText(value: string): Promise<void> } };
declare const location: { href: string };

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const okState = (input: unknown): DocV2State => {
  const validated = validateDocV2State(input);
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} at ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("invalid fixture");
  return validated.value;
};

const v2Doc = (title: string, paragraph: string) =>
  okState({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "heading",
          attrs: { nodeId: nodeIdOf(1), level: 1 },
          content: [{ type: "text", text: "Destino" }],
        },
        {
          type: "paragraph",
          attrs: { nodeId: nodeIdOf(2) },
          content: paragraph === "" ? [] : [{ type: "text", text: paragraph }],
        },
        {
          type: "paragraph",
          attrs: { nodeId: nodeIdOf(3) },
          content: [{ type: "text", text: title }],
        },
      ],
    },
  });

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

const seedV2Artifact = async (
  pool: Pool,
  input: { ownerId: string; state: DocV2State; title: string },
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
  return artifactId;
};

const seedV2PublicArtifact = async (
  pool: Pool,
  driver: MemoryDriver,
  input: { ownerId: string; state: DocV2State; title: string },
): Promise<string> => {
  const artifactId = randomUUID();
  const revisionId = randomUUID();
  const storageKey = `artifacts/seed-${artifactId}-v2`;
  const bytes = canonicalDocV2Bytes(input.state);
  const digest = createHash("sha256").update(bytes).digest("hex");
  driver.seed(storageKey, bytes, "application/json");
  await pool.query(
    `insert into artifacts ("id", "ownerId", "title", "kind", "observedSizeBytes", "publishedSeq")
     values ($1, $2, $3, 'markdown', $4, 1)`,
    [artifactId, input.ownerId, input.title, bytes.length],
  );
  await pool.query(
    `insert into "artifactRevisions" ("id", "artifactId", "tabId", "revision", "formatVersion", "seqFrom", "seqTo", "sizeBytes", "sha256", "storageKey")
     values ($1, $2, 'main', 1, 2, 0, 0, $3, $4, $5)`,
    [revisionId, artifactId, bytes.length, digest, storageKey],
  );
  await pool.query(`update artifacts set "currentRevisionId" = $1 where id = $2`, [revisionId, artifactId]);
  await pool.query(
    `insert into "documentTabs" ("artifactId", "tabId", "name", "position", "publishedSeq", "currentRevisionId")
     values ($1, 'main', 'main', 0, 1, $2)`,
    [artifactId, revisionId],
  );
  await pool.query(
    `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state", "anchors", "anchorMap", "protectedNodes")
     values ($1, 'main', 0, 2, $2::jsonb, '[]'::jsonb, $3::jsonb, '[]'::jsonb)`,
    [artifactId, JSON.stringify(input.state), JSON.stringify(buildAnchorMap([]))],
  );
  return artifactId;
};

type Harness = {
  apiUrl: string;
  uiUrl: string;
  database: Database;
  driver: MemoryDriver;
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
  let collab: Awaited<ReturnType<typeof attachCollabServer>> | null = null;
  let rooms: Rooms | null = null;
  let vite: ChildProcess | null = null;
  let admin: Pool | null = null;
  let databaseName = "";
  const rawUrl = new URL(DATABASE_URL);
  admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `artiflow_c2_browser_${randomUUID().replaceAll("-", "")}`;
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
    vite = spawn(
      process.execPath,
      [
        path.join(ROOT, "node_modules/vite/bin/vite.js"),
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
      driver: workspace.driver,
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

const openPage = async (input: {
  browser: Browser;
  uiUrl: string;
  cookie: string;
  path: string;
  installClipboardPermission?: boolean;
}): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await input.browser.newContext({ viewport: { width: 1440, height: 900 } });
  if (input.installClipboardPermission === true) {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(input.uiUrl).origin });
  }
  await context.route("https://example.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<h1>Example external</h1>" }),
  );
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
  await page.goto(`${input.uiUrl}${input.path}`, { waitUntil: "domcontentloaded" });
  return { context, page };
};

const api = async (uiUrl: string, cookie: string, pathname: string, init: RequestInit = {}): Promise<unknown> => {
  const headers = new Headers(init.headers);
  headers.set("cookie", cookie);
  headers.set("origin", uiUrl);
  headers.set("content-type", "application/json");
  const response = await fetch(`${uiUrl}${pathname}`, {
    ...init,
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  assert.equal(
    response.ok,
    true,
    `${init.method ?? "GET"} ${pathname} answered ${response.status}: ${text.slice(0, 200)}`,
  );
  return text === "" ? null : JSON.parse(text);
};

const seedV1Document = async (input: {
  uiUrl: string;
  cookie: string;
  text: string;
  comment?: { quotedText: string; body: string };
}): Promise<string> => {
  const created = (await api(input.uiUrl, input.cookie, "/api/artifacts/new", {
    method: "POST",
    body: JSON.stringify({ kind: "markdown" }),
  })) as { artifactId: string; revisionId: string };
  const saved = (await api(input.uiUrl, input.cookie, `/api/artifacts/${created.artifactId}/document`, {
    method: "PUT",
    body: JSON.stringify({ text: input.text, expectedSeq: 0 }),
  })) as { revisionId?: string; revisionNumber?: number };
  if (input.comment !== undefined) {
    const view = (await api(input.uiUrl, input.cookie, `/api/artifacts/${created.artifactId}/document-view`)) as {
      blocks: Array<{ id: string; kind: string; text: string }>;
    };
    const block = view.blocks.find(
      (entry) => entry.kind === "paragraph" && entry.text.includes(input.comment!.quotedText),
    );
    assert.ok(block, "the seeded paragraph for the comment exists");
    const offset = block.text.indexOf(input.comment.quotedText);
    assert.ok(offset >= 0);
    const revisionId = typeof saved.revisionId === "string" ? saved.revisionId : created.revisionId;
    await api(input.uiUrl, input.cookie, `/api/artifacts/${created.artifactId}/comments`, {
      method: "POST",
      body: JSON.stringify({
        anchor: { kind: "block", blockId: block.id, offset, quotedText: input.comment.quotedText },
        body: input.comment.body,
        expectedRevisionId: revisionId,
      }),
    });
  }
  return created.artifactId;
};

const writeClipboardAndPaste = async (page: Page, text: string): Promise<void> => {
  await page.bringToFront();
  await page.evaluate(async (value) => {
    await navigator.clipboard.writeText(value);
  }, text);
  await page.keyboard.press(`${MODIFIER}+V`);
};

const popupAfter = async (page: Page, action: () => Promise<void>): Promise<Page> => {
  const popupPromise = page.waitForEvent("popup", { timeout: 4000 }).catch(() => null);
  await action();
  const popup = await popupPromise;
  assert.ok(popup, "the link opened a new tab");
  await popup.waitForLoadState("domcontentloaded").catch(() => undefined);
  return popup;
};

const noPopupAfter = async (page: Page, action: () => Promise<void>): Promise<void> => {
  const popupPromise = page.waitForEvent("popup", { timeout: 700 }).catch(() => null);
  await action();
  const popup = await popupPromise;
  assert.equal(popup, null, "no new tab opened");
};

const waitSavedText = async (page: Page, expected: string, timeout = 12_000): Promise<void> => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if ((await page.locator(".markdown-editor").innerText()).includes(expected)) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`editor text never contained ${JSON.stringify(expected)}`);
};

test(
  "issue 247: a real clipboard paste of Markdown links creates internal and external links, keeps code literal and undoes once",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const account = await seedTrustedAccount(harness.database, { name: "C2 Paste Owner" });
      const cookie = await signInTrustedAccount(harness.apiUrl, harness.uiUrl, account);
      const artifactId = await seedV1Document({
        uiUrl: harness.uiUrl,
        cookie,
        text: "# Pegado\n\n## Destino\n\nPega aquí",
      });
      const { context, page } = await openPage({
        browser,
        uiUrl: harness.uiUrl,
        cookie,
        path: `/edit/${artifactId}`,
        installClipboardPermission: true,
      });
      try {
        await page.waitForSelector(".markdown-editor", { timeout: 15_000 });
        const target = page.locator(".markdown-editor p", { hasText: "Pega aquí" }).last();
        await target.click();
        await page.keyboard.press("End");
        await writeClipboardAndPaste(
          page,
          "[interno](#destino) y [externo](https://example.com) y `[codigo](#destino)` y [malo](javascript:alert(1))",
        );
        await page.waitForFunction(() => document.querySelectorAll(".markdown-editor a[href]").length >= 2, null, {
          timeout: 6000,
        });
        const links = await page.evaluate(() =>
          Array.from(document.querySelectorAll(".markdown-editor a[href]")).map((anchor) => ({
            text: anchor.textContent,
            href: anchor.getAttribute("href"),
            target: anchor.getAttribute("target"),
            rel: anchor.getAttribute("rel"),
          })),
        );
        assert.deepEqual(
          links.map((link) => [link.text, link.href]),
          [
            ["interno", "#destino"],
            ["externo", "https://example.com"],
          ],
          "Markdown links become link marks with their targets",
        );
        assert.equal(
          links.every((link) => link.target === "_blank" && (link.rel ?? "").includes("noopener")),
          true,
        );
        const pasted = await page.locator(".markdown-editor").innerText();
        assert.equal(pasted.includes("[interno]"), false, "the Markdown source is not stored literally");
        assert.equal(pasted.includes("[externo]"), false, "the external Markdown source is not stored literally");
        assert.equal(pasted.includes("[codigo](#destino)"), true, "a Markdown link inside code stays literal");
        assert.equal(await page.locator(".markdown-editor code", { hasText: "[codigo](#destino)" }).count(), 1);
        assert.equal(await page.locator(".markdown-editor a", { hasText: "codigo" }).count(), 0);
        assert.equal(pasted.includes("[malo](javascript:alert(1))"), true, "an unsafe URL stays literal");
        assert.equal(
          links.some((link) => (link.href ?? "").toLowerCase().startsWith("javascript:")),
          false,
          "unsafe schemes never become links",
        );
        await page.keyboard.press(`${MODIFIER}+z`);
        await page.waitForFunction(() => document.querySelectorAll(".markdown-editor a[href]").length === 0, null, {
          timeout: 5000,
        });
        assert.equal(
          (await page.locator(".markdown-editor").innerText()).includes("[interno](#destino)"),
          false,
          "one undo removes the whole pasted block",
        );
        assert.equal(
          (await page.locator(".markdown-editor").innerText()).includes("[codigo](#destino)"),
          false,
          "one undo removes the literal code part too",
        );
        await page.keyboard.press(`${MODIFIER}+Shift+z`);
        await page.waitForFunction(() => document.querySelectorAll(".markdown-editor a[href]").length >= 2, null, {
          timeout: 5000,
        });
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline) {
          const document = (await api(harness.uiUrl, cookie, `/api/artifacts/${artifactId}/document`)) as {
            text?: string;
          };
          if (typeof document.text === "string" && document.text.includes("[interno](#destino)")) break;
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector(".markdown-editor a[href]", { timeout: 15_000 });
        await waitSavedText(page, "externo");
        const reloaded = await page.evaluate(() =>
          Array.from(document.querySelectorAll(".markdown-editor a[href]")).map((anchor) => [
            anchor.textContent,
            anchor.getAttribute("href"),
          ]),
        );
        assert.deepEqual(reloaded, [
          ["interno", "#destino"],
          ["externo", "https://example.com"],
        ]);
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
  "issue 248: links open by deliberate action, Cmd/Ctrl-click, reading click and Enter while comment markers keep their thread",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const account = await seedTrustedAccount(harness.database, { name: "C2 Link Owner" });
      const cookie = await signInTrustedAccount(harness.apiUrl, harness.uiUrl, account);
      const artifactId = await seedV1Document({
        uiUrl: harness.uiUrl,
        cookie,
        text: "# Enlaces\n\nPega [External](https://example.com) y [Docs](https://example.com/docs) aquí.\n\nTambién [Jump](#destino) y [Unsafe](javascript:alert(1)).\n\n## Destino\n\nFinal del documento.",
        comment: { quotedText: "External", body: "Seed thread for link marker" },
      });
      const { context, page } = await openPage({
        browser,
        uiUrl: harness.uiUrl,
        cookie,
        path: `/edit/${artifactId}`,
      });
      try {
        await page.waitForSelector(".markdown-editor a[href]", { timeout: 15_000 });
        await page.waitForSelector(".markdown-editor [data-comment-id]", { timeout: 15_000 });
        const external = page.locator(".markdown-editor a", { hasText: /^External$/ });
        const targetAttr = await external.getAttribute("target");
        const relAttr = await external.getAttribute("rel");
        assert.equal(targetAttr, "_blank");
        assert.match(relAttr ?? "", /noopener/);
        assert.match(relAttr ?? "", /noreferrer/);
        const unsafe = await page.locator(".markdown-editor a", { hasText: "Unsafe" }).getAttribute("href");
        assert.equal((unsafe ?? "").toLowerCase().startsWith("javascript:"), false, "unsafe link href is not rendered");
        await noPopupAfter(page, () =>
          page.locator(".markdown-editor span[data-comment-id]", { hasText: "External" }).click(),
        );
        const panel = page.getByRole("complementary", { name: "Comments" });
        await panel.waitFor({ state: "visible", timeout: 5000 });
        assert.equal(await panel.innerText().then((text) => text.includes("Seed thread for link marker")), true);
        const docs = page.locator(".markdown-editor a", { hasText: /^Docs$/ });
        await noPopupAfter(page, () => docs.click());
        const popup = await popupAfter(page, () =>
          docs.click({ modifiers: [process.platform === "darwin" ? "Meta" : "Control"] }),
        );
        assert.match(popup.url(), /^https:\/\/example\.com\/docs/);
        await popup.close();
        await page.goto(`${harness.uiUrl}/edit/${artifactId}?view=read`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(".markdown-editor a[href]", { timeout: 15_000 });
        const docsReading = page.locator(".markdown-editor a", { hasText: /^Docs$/ });
        const readingPopup = await popupAfter(page, () => docsReading.click());
        assert.match(readingPopup.url(), /^https:\/\/example\.com\/docs/);
        await readingPopup.close();
        const externalReading = page.locator(".markdown-editor a", { hasText: /^External$/ });
        await externalReading.focus();
        const enterPopup = await popupAfter(page, () => page.keyboard.press("Enter"));
        assert.match(enterPopup.url(), /^https:\/\/example\.com\//);
        await enterPopup.close();
        const jump = page.locator(".markdown-editor a", { hasText: /^Jump$/ });
        await noPopupAfter(page, () => jump.click());
        assert.equal(page.url().includes("?view=read"), true, "an internal anchor does not navigate away");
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
  "C2 docs v2: real clipboard Markdown links, safe URLs, literal code, one undo, opening gestures and reload",
  { skip: SKIP_BROWSER, timeout: 150_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const account = await seedTrustedAccount(harness.database, { name: "C2 v2 Owner" });
      const cookie = await signInTrustedAccount(harness.apiUrl, harness.uiUrl, account);
      const artifactId = await seedV2Artifact(harness.database.pool, {
        ownerId: account.userId,
        title: "C2 v2 doc",
        state: v2Doc("Final", "Pega aquí"),
      });
      const { context, page } = await openPage({
        browser,
        uiUrl: harness.uiUrl,
        cookie,
        path: `/edit/${artifactId}`,
        installClipboardPermission: true,
      });
      try {
        await page.waitForSelector(".docv2-editor-content", { timeout: 15_000 });
        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="docv2-connection"]')?.textContent === "Connected" &&
            document.querySelector('[data-testid="docv2-save"]')?.textContent === "Saved",
          null,
          { timeout: 20_000 },
        );
        const paragraph = page.locator(".docv2-editor-content p", { hasText: "Pega aquí" }).first();
        await paragraph.click();
        await page.keyboard.press("End");
        await writeClipboardAndPaste(
          page,
          "[interno](#destino) y [externo](https://example.com) y `[codigo](#destino)` y [malo](javascript:alert(1))",
        );
        await page.waitForFunction(
          () =>
            document.querySelectorAll('.docv2-editor-content a[href="#destino"]').length === 1 &&
            document.querySelectorAll('.docv2-editor-content a[href="https://example.com"]').length === 1,
          null,
          { timeout: 6000 },
        );
        const state = await page.evaluate(() => ({
          links: Array.from(document.querySelectorAll(".docv2-editor-content a[href]")).map((anchor) => ({
            text: anchor.textContent,
            href: anchor.getAttribute("href"),
            target: anchor.getAttribute("target"),
            rel: anchor.getAttribute("rel"),
          })),
          text: document.querySelector(".docv2-editor-content")?.textContent ?? "",
        }));
        assert.deepEqual(
          state.links.map((link) => [link.text, link.href]),
          [
            ["interno", "#destino"],
            ["externo", "https://example.com"],
          ],
        );
        assert.equal(
          state.links.every((link) => link.target === "_blank" && (link.rel ?? "").includes("noopener")),
          true,
        );
        assert.equal(state.text.includes("[interno]"), false);
        assert.equal(state.text.includes("[codigo](#destino)"), true);
        assert.equal(await page.locator(".docv2-editor-content code", { hasText: "[codigo](#destino)" }).count(), 1);
        assert.equal(await page.locator(".docv2-editor-content a", { hasText: "codigo" }).count(), 0);
        assert.equal(state.text.includes("[malo](javascript:alert(1))"), true);
        await page.keyboard.press(`${MODIFIER}+z`);
        await page.waitForFunction(
          () =>
            document.querySelectorAll(".docv2-editor-content a[href]").length === 0 &&
            (document.querySelector(".docv2-editor-content")?.textContent ?? "").includes("Pega aquí"),
          null,
          { timeout: 5000 },
        );
        assert.equal(
          (await page.locator(".docv2-editor-content").innerText()).includes("[codigo](#destino)"),
          false,
          "one undo removes the pasted block",
        );
        await page.keyboard.press(`${MODIFIER}+Shift+z`);
        await page.waitForFunction(
          () => document.querySelectorAll(".docv2-editor-content a[href]").length === 2,
          null,
          { timeout: 5000 },
        );
        await page.waitForFunction(
          () => document.querySelector('[data-testid="docv2-save"]')?.textContent === "Saved",
          null,
          { timeout: 15_000 },
        );
        const external = page.locator('.docv2-editor-content a[href="https://example.com"]');
        await noPopupAfter(page, () => external.click());
        const editPopup = await popupAfter(page, () =>
          external.click({ modifiers: [process.platform === "darwin" ? "Meta" : "Control"] }),
        );
        assert.match(editPopup.url(), /^https:\/\/example\.com\//);
        await editPopup.close();
        const externalBox = await page.locator(".docv2-editor-content a[href='https://example.com']").boundingBox();
        assert.ok(externalBox);
        await page.mouse.move(externalBox.x + 1, externalBox.y + externalBox.height / 2);
        await page.mouse.down();
        await page.mouse.move(externalBox.x + externalBox.width - 1, externalBox.y + externalBox.height / 2, {
          steps: 6,
        });
        await page.mouse.up();
        await page.getByRole("button", { name: "Link", exact: true }).click();
        await page.getByRole("dialog", { name: "Link editor" }).waitFor({ state: "visible", timeout: 5000 });
        const actionPopup = await popupAfter(page, () => page.getByRole("button", { name: "Open link" }).click());
        assert.match(actionPopup.url(), /^https:\/\/example\.com\//);
        await actionPopup.close();
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector('.docv2-editor-content a[href="https://example.com"]', { timeout: 15_000 });
        assert.equal(await page.locator(".docv2-editor-content a").count(), 2, "links survive a reload after autosave");
        await page.getByRole("button", { name: "Viewing" }).click();
        await page.waitForFunction(() => new URL(location.href).searchParams.get("view") === "read", null, {
          timeout: 5000,
        });
        const readingExternal = page.locator('.docv2-editor-content a[href="https://example.com"]');
        const readingPopup = await popupAfter(page, () => readingExternal.click());
        assert.match(readingPopup.url(), /^https:\/\/example\.com\//);
        await readingPopup.close();
        await readingExternal.focus();
        const enterPopup = await popupAfter(page, () => page.keyboard.press("Enter"));
        assert.match(enterPopup.url(), /^https:\/\/example\.com\//);
        await enterPopup.close();
        const publicState = okState({
          formatVersion: 2,
          kind: "doc",
          doc: {
            type: "doc",
            attrs: { schemaVersion: 1 },
            content: [
              {
                type: "heading",
                attrs: { nodeId: nodeIdOf(1), level: 1 },
                content: [{ type: "text", text: "Destino" }],
              },
              {
                type: "paragraph",
                attrs: { nodeId: nodeIdOf(2) },
                content: [
                  { type: "text", text: "Ver " },
                  {
                    type: "text",
                    text: "externo",
                    marks: [{ type: "link", attrs: { href: "https://example.com", title: null } }],
                  },
                  { type: "text", text: " y " },
                  {
                    type: "text",
                    text: "interno",
                    marks: [{ type: "link", attrs: { href: "#destino", title: null } }],
                  },
                ],
              },
            ],
          },
        });
        const publicArtifactId = await seedV2PublicArtifact(harness.database.pool, harness.driver, {
          ownerId: account.userId,
          title: "C2 public doc",
          state: publicState,
        });
        const link = (await api(harness.uiUrl, cookie, `/api/artifacts/${publicArtifactId}/links`, {
          method: "POST",
          body: JSON.stringify({}),
        })) as { token: string };
        const publicContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        await publicContext.route("https://example.com/**", (route) =>
          route.fulfill({ status: 200, contentType: "text/html", body: "<h1>Example external</h1>" }),
        );
        const publicPage = await publicContext.newPage();
        try {
          await publicPage.goto(`${harness.uiUrl}/share/${link.token}`, { waitUntil: "domcontentloaded" });
          await publicPage.waitForSelector(".docv2 a[href]", { timeout: 15_000 });
          const publicLinks = await publicPage.evaluate(() =>
            Array.from(document.querySelectorAll(".docv2 a[href]")).map((anchor) => ({
              text: anchor.textContent,
              href: anchor.getAttribute("href"),
              target: anchor.getAttribute("target"),
              rel: anchor.getAttribute("rel"),
            })),
          );
          assert.deepEqual(
            publicLinks.find((entry) => entry.text === "externo"),
            {
              text: "externo",
              href: "https://example.com",
              target: "_blank",
              rel: "noopener noreferrer",
            },
          );
          assert.deepEqual(
            publicLinks.find((entry) => entry.text === "interno"),
            {
              text: "interno",
              href: "#destino",
              target: null,
              rel: null,
            },
          );
          const publicPopupPromise = publicPage.waitForEvent("popup", { timeout: 4000 }).catch(() => null);
          await publicPage.locator(".docv2 a", { hasText: "externo" }).click();
          const publicPopup = await publicPopupPromise;
          assert.ok(publicPopup, "the public external link opens in a new tab");
          assert.match(publicPopup.url(), /^https:\/\/example\.com\//);
          await publicPopup.close();
          assert.equal((await publicPage.url()).includes("?tab="), false);
          assert.equal(await publicPage.locator(".docv2 a[href^='javascript:']").count(), 0);
        } finally {
          await publicContext.close();
        }
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);
