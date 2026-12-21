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
import { wrapDocPersistenceMetadata } from "../apps/api/src/domain/documents/doc-tool-transport.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { seedTrustedAccount, signInTrustedAccount } from "./helpers/trusted-accounts.ts";

declare const document: {
  querySelector(selector: string): { textContent?: string | null } | null;
  querySelectorAll(selector: string): ArrayLike<{ getAttribute(name: string): string | null }>;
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

const id = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const okState = (content: unknown[]): DocState => {
  const validated = validateDocState({
    formatVersion: 2,
    kind: "doc",
    doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
  });
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("invalid fixture");
  return validated.value;
};

const heading = (nodeId: string, level: number, text: string) => ({
  type: "heading",
  attrs: { nodeId, level },
  content: text === "" ? [] : [{ type: "text", text }],
});
const paragraph = (nodeId: string, text: string) => ({
  type: "paragraph",
  attrs: { nodeId },
  content: text === "" ? [] : [{ type: "text", text }],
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

const draftStateOf = async (
  database: Database,
  artifactId: string,
  tabId = "main",
): Promise<{ seq: number; state: DocState }> => {
  const rows = await database.pool.query<{ seq: number; state: unknown }>(
    `select seq, state from "documentDrafts" where "artifactId" = $1 and "tabId" = $2`,
    [artifactId, tabId],
  );
  const row = rows.rows[0];
  assert.ok(row, `draft exists for ${tabId}`);
  const validated = validateDocState(row.state);
  assert.equal(validated.ok, true);
  if (!validated.ok) throw new Error("invalid draft");
  return { seq: row.seq, state: validated.value };
};

const openEditor = async (input: {
  browser: Browser;
  origin: string;
  artifactId: string;
  cookie: string;
  tabId?: string;
  readOnly?: boolean;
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
  await context.addInitScript(() => {
    class SilentEventSource {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      close(): void {}
    }
    Object.defineProperty(globalThis, "EventSource", { value: SilentEventSource, configurable: true });
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log("[c8 pageerror]", error.message));
  const query = input.tabId === undefined || input.tabId === "main" ? "" : `?tab=${encodeURIComponent(input.tabId)}`;
  await page.goto(`${input.origin}/edit/${input.artifactId}${query}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".doc-editor-content", { timeout: 15_000 });
  await page.waitForFunction(
    (readOnly) =>
      document.querySelector('[data-testid="doc-connection"]')?.textContent ===
        (readOnly ? "Read-only" : "Connected") &&
      document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
    input.readOnly === true,
    { timeout: 20_000 },
  );
  await page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
  if (input.readOnly !== true) await page.waitForSelector("nav[aria-label='Outline']", { timeout: 10_000 });
  return { context, page };
};

const waitSaved = async (page: Page, timeout = 15_000): Promise<void> => {
  try {
    await page.waitForFunction(
      () => document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
      null,
      { timeout },
    );
  } catch (error) {
    const state = await page.evaluate(() => ({
      save: document.querySelector('[data-testid="doc-save"]')?.textContent,
      connection: document.querySelector('[data-testid="doc-connection"]')?.textContent,
      notice: document.querySelector(".doc-notice")?.textContent,
      conflict: document.querySelector(".doc-conflict-bar")?.textContent,
      indexBlock: document.querySelector("[data-node-id]")?.outerHTML?.slice(0, 120),
    }));
    console.error("waitSaved state", JSON.stringify(state));
    throw error;
  }
};

const placeCaretAtEnd = async (page: Page, nodeId: string): Promise<void> => {
  const selector = `.doc-editor-content [data-node-id="${nodeId}"]`;
  await page.locator(selector).first().click();
  await page.keyboard.press("End");
};

type Harness = { apiUrl: string; uiUrl: string; database: Database; stop: () => Promise<void> };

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
  databaseName = `artiflow_c8_browser_${randomUUID().replaceAll("-", "")}`;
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
      process.execPath,
      [
        viteBin,
        "--bypass-lock",
        "--config",
        "apps/dashboard/vite.config.ts",
        "--port",
        String(uiPort),
        "--strictPort",
        "--host",
        "127.0.0.1",
      ],
      { cwd: ROOT, env: { ...process.env, ARTIFLOW_API_PROXY_TARGET: apiUrl }, stdio: ["ignore", "ignore", "pipe"] },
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

const apiMutation = (apiUrl: string, origin: string, cookie: string, path: string, body?: unknown) =>
  fetch(`${apiUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin, cookie },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15_000),
  });

test(
  "navigation, index, references, section moves, tab duplicate/recovery, search/replace undo and permissions hold across two sessions and reload",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "C8 Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "C8 Editor" });
      const readerAccount = await seedTrustedAccount(database, { name: "C8 Reader" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const editorCookie = await signInTrustedAccount(apiUrl, uiUrl, editorAccount);
      const readerCookie = await signInTrustedAccount(apiUrl, uiUrl, readerAccount);
      const state = okState([
        heading(id(1), 1, "C8 verification"),
        paragraph(id(2), "Intro alpha old"),
        heading(id(3), 2, "First section"),
        paragraph(id(4), "Alpha body old"),
        heading(id(5), 3, "Subsection"),
        paragraph(id(6), "Detail old"),
        heading(id(7), 2, "Second section"),
        paragraph(id(8), "Beta body old"),
        paragraph(id(9), "Locked old"),
      ]);
      const artifactId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        readerId: readerAccount.userId,
        state,
        title: "C8 verification",
      });

      const owner = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      const editor = await openEditor({ browser, origin: uiUrl, artifactId, cookie: editorCookie });
      await owner.page.getByRole("button", { name: "Go to section: First section" }).waitFor();
      assert.equal(await owner.page.getByRole("button", { name: "Go to section: Subsection" }).count(), 1);
      assert.equal(await editor.page.getByRole("button", { name: "Go to section: Second section" }).count(), 1);

      await editor.page.locator(`.doc-editor-content [data-node-id="${id(3)}"]`).click();
      await editor.page.getByRole("button", { name: /Block actions:/ }).click();
      await editor.page.getByRole("menuitem", { name: "Move section down" }).click();
      const expectedOrder = [id(1), id(2), id(7), id(8), id(9), id(3), id(4), id(5), id(6)];
      for (const session of [owner.page, editor.page]) {
        await session.waitForFunction(
          (expected) =>
            JSON.stringify(
              Array.from(document.querySelectorAll(".doc-editor-content > *")).map((node) =>
                node.getAttribute("data-node-id"),
              ),
            ) === JSON.stringify(expected),
          expectedOrder,
          { timeout: 20_000 },
        );
        await waitSaved(session, 20_000);
      }
      const moved = await draftStateOf(database, artifactId);
      assert.equal(
        JSON.stringify(moved.state.doc.content.map((node) => node.attrs.nodeId)),
        JSON.stringify(expectedOrder),
        "moving a section preserves every node id",
      );

      const protectedResponse = await apiMutation(
        apiUrl,
        uiUrl,
        ownerCookie,
        `/api/artifacts/${artifactId}/document/protection`,
        { tabId: "main", add: [id(9)] },
      );
      assert.equal(protectedResponse.status, 200);
      await owner.page.reload({ waitUntil: "domcontentloaded" });
      await owner.page.waitForSelector(".doc-editor-content");
      await owner.page.keyboard.press("ControlOrMeta+f");
      await owner.page.getByRole("dialog", { name: "Find and replace" }).waitFor({ timeout: 10_000 });
      await owner.page.getByRole("textbox", { name: "Search text" }).fill("old");
      await owner.page.getByRole("textbox", { name: "Replace with" }).fill("new");
      await owner.page.getByText("1 match in protected blocks is skipped when replacing.").waitFor({ timeout: 10_000 });
      await owner.page.getByRole("button", { name: "Replace all" }).click();
      await waitSaved(owner.page, 20_000);
      const replacedText = await owner.page.locator(".doc-editor-content").innerText();
      assert.ok(replacedText.includes("Intro alpha new"));
      assert.ok(replacedText.includes("Alpha body new"));
      assert.ok(replacedText.includes("Detail new"));
      assert.ok(replacedText.includes("Beta body new"));
      assert.ok(replacedText.includes("Locked old"), "protected block is not replaced");
      await owner.page.getByRole("button", { name: "Undo" }).click();
      await waitSaved(owner.page, 20_000);
      const undoneText = await owner.page.locator(".doc-editor-content").innerText();
      for (const phrase of ["Intro alpha old", "Alpha body old", "Detail old", "Beta body old", "Locked old"]) {
        assert.ok(undoneText.includes(phrase), `single undo restores ${phrase}`);
      }
      await owner.page.reload({ waitUntil: "domcontentloaded" });
      await owner.page.waitForSelector(".doc-editor-content");
      const afterReloadText = await owner.page.locator(".doc-editor-content").innerText();
      assert.ok(afterReloadText.includes("Intro alpha old"));
      assert.ok(afterReloadText.includes("Locked old"));

      await owner.page.getByRole("button", { name: "Insert", exact: true }).click();
      await owner.page.getByRole("menuitem", { name: "Table of contents" }).click();
      await waitSaved(owner.page, 20_000);
      const withIndex = await draftStateOf(database, artifactId);
      const indexNode = withIndex.state.doc.content.find(
        (node) => node.type === "bulletList" && node.attrs.index !== undefined,
      );
      assert.ok(indexNode !== undefined && indexNode.type === "bulletList");
      if (indexNode?.type === "bulletList") {
        assert.deepEqual(indexNode.attrs.index, { levels: [1, 2, 3, 4, 5, 6], scope: "document" });
        assert.ok(JSON.stringify(indexNode).includes(id(3)), "index references stable heading ids");
        assert.ok(JSON.stringify(indexNode).includes(id(7)), "document scope keeps every heading");
      }
      await owner.page.locator(".doc-editor-content li").first().click();
      await owner.page.getByRole("region", { name: "Table of contents settings" }).waitFor({ timeout: 10_000 });
      await owner.page.getByRole("checkbox", { name: "Include level 1" }).click();
      await waitSaved(owner.page, 20_000);
      const narrowed = await draftStateOf(database, artifactId);
      const narrowedNode = narrowed.state.doc.content.find(
        (node) => node.type === "bulletList" && node.attrs.index !== undefined,
      );
      assert.ok(narrowedNode !== undefined && narrowedNode.type === "bulletList");
      if (narrowedNode?.type === "bulletList") {
        assert.deepEqual(narrowedNode.attrs.index, { levels: [2, 3, 4, 5, 6], scope: "document" });
      }
      await placeCaretAtEnd(owner.page, id(2));
      await owner.page.getByRole("button", { name: "Insert", exact: true }).click();
      await owner.page.getByRole("menuitem", { name: "Reference to section" }).click();
      await owner.page
        .getByRole("dialog", { name: "Reference to section" })
        .getByRole("button", { name: /Second section/ })
        .click();
      await waitSaved(owner.page, 20_000);
      const withReference = await draftStateOf(database, artifactId);
      const intro = withReference.state.doc.content.find((node) => node.attrs.nodeId === id(2));
      assert.ok(intro !== undefined && intro.type === "paragraph");
      if (intro?.type === "paragraph") {
        assert.ok(
          intro.content.some((inline) => inline.type === "internalRef" && inline.attrs.targetNodeId === id(7)),
          "internal reference keeps the target heading id",
        );
      }
      await owner.page.reload({ waitUntil: "domcontentloaded" });
      await owner.page.waitForSelector(".doc-editor-content");
      assert.ok((await owner.page.locator(".doc-editor-content").innerText()).includes("↗ Second section"));

      await owner.page.getByRole("button", { name: "Tabs", exact: true }).click();
      await owner.page.getByRole("button", { name: "Add tab" }).click();
      await owner.page.waitForURL(/tab=untitled-tab/, { timeout: 10_000 });
      await owner.page.waitForSelector(".doc-editor-content");
      await owner.page.locator(".doc-editor-content").click();
      await owner.page.keyboard.type("Notes body");
      await waitSaved(owner.page, 20_000);
      const notesDraft = await draftStateOf(database, artifactId, "untitled-tab");
      assert.equal(notesDraft.state.formatVersion, 2);
      assert.ok(JSON.stringify(notesDraft.state).includes("Notes body"));
      await owner.page.goto(`${uiUrl}/edit/${artifactId}`, { waitUntil: "domcontentloaded" });
      await owner.page.waitForSelector(".doc-editor-content");
      await owner.page.getByRole("button", { name: "Tabs", exact: true }).click();
      await owner.page.getByRole("button", { name: "Tab actions: Main" }).click();
      await owner.page.getByRole("menuitem", { name: "Duplicate tab: Main" }).click();
      await owner.page.waitForURL(/tab=main-copy/, { timeout: 10_000 });
      await owner.page.waitForSelector(".doc-editor-content");
      const originalIds = new Set(
        (await draftStateOf(database, artifactId)).state.doc.content.map((node) => node.attrs.nodeId),
      );
      const copyDraft = await draftStateOf(database, artifactId, "main-copy");
      const copyIds = copyDraft.state.doc.content.map((node) => node.attrs.nodeId);
      assert.ok(copyIds.length > 0);
      for (const nodeId of copyIds) assert.ok(!originalIds.has(nodeId), `copied node ${nodeId} has a fresh id`);
      assert.ok((await owner.page.locator(".doc-editor-content").innerText()).includes("C8 verification"));
      await owner.page.getByRole("button", { name: "Tabs", exact: true }).click();
      await owner.page.getByRole("button", { name: "Tab actions: Main copy" }).click();
      await owner.page.getByRole("menuitem", { name: "Rename tab: Main copy" }).click();
      await owner.page.getByRole("textbox", { name: "Rename tab" }).fill("Notes copy");
      await owner.page.getByRole("textbox", { name: "Rename tab" }).press("Enter");
      await owner.page.getByRole("button", { name: "Tab actions: Notes copy" }).waitFor({ timeout: 10_000 });
      await owner.page.getByRole("button", { name: "Tab actions: Notes copy" }).click();
      await owner.page.getByRole("menuitem", { name: "Delete tab: Notes copy" }).click();
      await owner.page.waitForURL((url) => !url.searchParams.has("tab"), { timeout: 10_000 });
      await owner.page.getByRole("button", { name: "Tabs", exact: true }).click();
      await owner.page.getByRole("button", { name: "Deleted tabs" }).click();
      await owner.page.getByRole("button", { name: "Recover tab: Notes copy" }).waitFor({ timeout: 10_000 });
      await owner.page.getByRole("button", { name: "Recover tab: Notes copy" }).click();
      await owner.page.waitForURL(/tab=main-copy/, { timeout: 10_000 });
      await owner.page.waitForSelector(".doc-editor-content");
      assert.ok((await owner.page.locator(".doc-editor-content").innerText()).includes("C8 verification"));
      await owner.page.reload({ waitUntil: "domcontentloaded" });
      await owner.page.waitForSelector(".doc-editor-content");
      await owner.page.waitForFunction(
        () => document.querySelector("button[aria-label='Tabs']")?.textContent?.includes("Notes copy") === true,
        null,
        { timeout: 10_000 },
      );

      const reader = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: readerCookie,
        readOnly: true,
      });
      assert.equal(await reader.page.locator(".doc-editor-content").getAttribute("aria-readonly"), "true");
      assert.equal(await reader.page.getByRole("button", { name: "Insert", exact: true }).count(), 0);
      assert.equal(await reader.page.getByRole("button", { name: "Mode: Viewing" }).count(), 1);
      await reader.page.getByRole("button", { name: "Tabs", exact: true }).click();
      assert.equal(await reader.page.getByRole("button", { name: "Add tab" }).isDisabled(), true);
      await reader.page.getByRole("button", { name: "Tab actions: Main" }).click();
      assert.equal(await reader.page.getByRole("menuitem", { name: "Duplicate tab: Main" }).isDisabled(), true);
      const duplicateStatus = await apiMutation(
        apiUrl,
        uiUrl,
        readerCookie,
        `/api/artifacts/${artifactId}/tabs/main/duplicate`,
        {
          tabId: "reader-copy",
          name: "Reader copy",
        },
      );
      assert.equal(duplicateStatus.status, 403);
      const trashStatus = await fetch(`${apiUrl}/api/artifacts/${artifactId}/tabs/trash`, {
        headers: { cookie: readerCookie },
        signal: AbortSignal.timeout(15_000),
      });
      assert.equal(trashStatus.status, 403);
      const deleteStatus = await fetch(`${apiUrl}/api/artifacts/${artifactId}/tabs/untitled-tab`, {
        method: "DELETE",
        headers: { cookie: readerCookie, origin: uiUrl, "content-type": "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
      assert.equal(deleteStatus.status, 403);
      const readerText = await reader.page.locator(".doc-editor-content").innerText();
      assert.ok(readerText.includes("C8 verification"));
      assert.ok(readerText.includes("Locked old"));

      await owner.context.close();
      await editor.context.close();
      await reader.context.close();
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);
